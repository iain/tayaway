# frozen_string_literal: true

# Mutation numbers for queued commands (doc/sync/protocol-redesign.md,
# section 3). A request carrying Sync-Client-ID and Sync-Mutation-ID runs in
# one transaction that holds its client's row lock:
#
# - A number at or below the client's last one is a resend: it gets the
#   stored outcome and changes nothing (SYNC-G-102). A resend arriving while
#   the original still runs waits on the lock, then lands here, so there is
#   no "still in flight" answer.
# - A new number runs the route with the sync.* settings the change-log
#   trigger copies into its entries. Success and rejections (4xx) both
#   commit, as without sync headers, so a rejection keeps its audit row; both
#   become the client's last number and its stored outcome. Anything else
#   rolls back entirely, so a retry runs it again.
#
# A client belongs to the user who first used it; another user's request
# with it is refused (SYNC-G-106). Requests without the headers run as
# they are.
#
# Sync-User-ID names who made the change. A browser's session can become
# another user's before the page sending the change finds out, so it is then
# refused with a Retry-After: the client keeps it until it knows.
module SyncMutation
  CLIENT_HEADER = "HTTP_SYNC_CLIENT_ID"
  MUTATION_HEADER = "HTTP_SYNC_MUTATION_ID"
  ACKED_HEADER = "HTTP_SYNC_ACKED_MUTATION_ID"
  USER_HEADER = "HTTP_SYNC_USER_ID"
  OUTCOME_HEADER = "sync-mutation-outcome"
  SCOPES_HEADER = "sync-mutation-scopes"
  # On a rejection: who changed what the mutation touched since its user
  # saw it (SYNC-G-604)
  CONFLICT_HEADER = "sync-conflict-by"
  REFUSED_HEADER = "sync-refused"
  # evilution:equivalent: nothing mutates it
  MUTATING_METHODS = %w[POST PUT PATCH DELETE].freeze
  # evilution:equivalent: nothing mutates it
  JSON_HEADERS = { "content-type" => "application/json" }.freeze

  class << self
    def wrap(request:, user:, &)
      mutation = mutation_of(request, user)
      return yield if mutation.nil?

      client_id, mutation_id = mutation
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond)
      response = RequestContext.with(sync_mutation: "#{client_id}:#{mutation_id}") do
        if made_by?(user, request)
          locked_transaction(client_id, mutation_id, request, user, &)
        else
          headers = JSON_HEADERS.merge("retry-after" => "5", REFUSED_HEADER => "another-user")
          [409, headers, [JSON.dump({ error: "This change was made by another user" })]]
        end
      end
      protocol = ClientProtocol.parse(request.env["HTTP_X_CLIENT_VERSION"])
      log_metrics(response, protocol, Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond) - started)
      # No response: no route matched, so routing goes on as without headers
      throw :halt, response if response
    end

    # evilution:equivalent: visibility only
    private

    # Clients from before the header don't say
    def made_by?(user, request)
      maker_id = request.env[USER_HEADER]
      maker_id.nil? || maker_id == user.id.to_s
    end

    def locked_transaction(client_id, mutation_id, request, user, &)
      DB.transaction do
        response = respond(client_id, mutation_id, request, user, &)
        DB.rollback_on_exit(savepoint: true) unless response && settled?(response.first)
        response
      end
    rescue Sequel::SerializationFailure
      # Two mutations took the change log's counter locks in opposite order
      # and the database aborted one. Nothing was kept, so the client's resend
      # with the same number runs it again.
      [503, JSON_HEADERS.merge("retry-after" => "1"), [JSON.dump({ error: "Please retry" })]]
    end

    def respond(client_id, mutation_id, request, user, &)
      client = lock_client(client_id, user.id)
      if client
        forget_acknowledged(client_id, request)
        if mutation_id <= client.fetch(:last_mutation_id)
          replay(client_id, mutation_id)
        else
          run(client_id, mutation_id, request, user, &)
        end
      else
        [403, JSON_HEADERS.dup, [JSON.dump({ error: "This client belongs to another user" })]]
      end
    end

    # SYNC-G-1101: how long mutations take, lock wait included, and how
    # they end, per protocol
    def log_metrics(response, protocol, elapsed_ms)
      if response
        status, headers, = response
        outcome = headers.fetch(OUTCOME_HEADER, "unrecorded")
      else
        outcome = "unrouted"
        status = "none"
      end
      APP_LOGGER.info { "[SyncMetrics] mutation protocol=#{protocol} outcome=#{outcome} status=#{status} ms=#{elapsed_ms}" }
    end

    # [client_id, mutation_id] when the request carries valid sync headers
    def mutation_of(request, user)
      client_id = request.env[CLIENT_HEADER]
      mutation_id = Integer(request.env[MUTATION_HEADER], 10, exception: false)
      valid = [user, MUTATING_METHODS.include?(request.request_method), UUID::REGEX.match?(client_id), mutation_id&.positive?]
      if valid.all?
        [client_id, mutation_id]
      end
    end

    # The client's row, locked; nil when it belongs to another user
    def lock_client(client_id, user_id)
      DB[:sync_clients].insert_conflict.insert(client_id: client_id, user_id: user_id)
      DB[:sync_clients].where(client_id: client_id, user_id: user_id).for_update.first
    end

    def forget_acknowledged(client_id, request)
      acked = Integer(request.env[ACKED_HEADER], 10, exception: false)
      DB[:sync_mutation_outcomes].where(client_id: client_id).where { mutation_id <= acked }.delete
    end

    def replay(client_id, mutation_id)
      stored = DB[:sync_mutation_outcomes].where(client_id: client_id, mutation_id: mutation_id).first
      if stored
        status = stored.fetch(:response_status)
        [status, outcome_headers(status, stored.fetch(:scopes), stored.fetch(:conflict_by)), [stored.fetch(:response_body)]]
      else
        # Acknowledged and forgotten: the client already had the outcome
        [200, JSON_HEADERS.merge(OUTCOME_HEADER => "duplicate"), ["{}"]]
      end
    end

    def run(client_id, mutation_id, request, user)
      settings = "SELECT set_config('sync.client_id', ?, true), set_config('sync.mutation_id', ?, true)"
      DB.run(Sequel.lit(settings, client_id, mutation_id.to_s))
      seen = SyncOverwrites.before(request, user)
      response = catch(:halt) do
        yield
        # evilution:equivalent: false says "no route answered" as well as nil
        nil
      end
      if response && settled?(response.first)
        record(client_id, mutation_id, response, conflict_author(seen, response.first, user))
      else
        response
      end
    end

    # Applied or rejected: either way the server has decided, and a resend
    # must get the same answer. A 5xx or a route that never halted hasn't.
    def settled?(status)
      [2, 4].include?(status / 100)
    end

    def applied?(status)
      status / 100 == 2
    end

    # Reports what an applied mutation overwrote; for a rejected one, who
    # changed what it touched first, if anyone
    def conflict_author(seen, status, user)
      if applied?(status)
        SyncOverwrites.report(seen, user)
        nil
      else
        SyncOverwrites.conflict_author_name(seen, user)
      end
    end

    def record(client_id, mutation_id, response, conflict_by)
      status, _headers, body_parts = response
      changes = changes_of(client_id, mutation_id)
      # evilution:equivalent: scopes are strings, so flat_map gives the same list
      changed = changes.map(&:last)
      scopes = changed.to_set.sort.join(",")
      body = with_object_scopes(body_of(body_parts), changes)
      DB[:sync_clients].where(client_id: client_id)
                       .update(last_mutation_id: mutation_id, updated_at: Sequel::CURRENT_TIMESTAMP)
      DB[:sync_mutation_outcomes].insert(client_id: client_id, mutation_id: mutation_id, response_status: status,
                                         response_body: body, scopes: scopes, conflict_by: conflict_by
      )
      [status, outcome_headers(status, scopes, conflict_by), [body]]
    end

    # Reads every chunk and closes the body, so callbacks it registered fire
    def body_of(body_parts)
      parts = []
      body_parts.each { |chunk| parts << chunk }
      body_parts.close if body_parts.respond_to?(:close)
      parts.join
    end

    # The mutation's change-log entries, as [object_id, scope] pairs. Fires
    # the deferred change-log triggers first, so they can be read before
    # commit; the counter locks they take are held until the commit right
    # after.
    def changes_of(client_id, mutation_id)
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
      pairs = DB[:sync_changes].where(client_id: client_id, mutation_id: mutation_id).select_map(%i[object_id scope])
      pairs.to_set.sort
    end

    # Adds where each returned object was logged, so the client files it
    # there instead of under the workspace it sent the command from
    def with_object_scopes(body, changes)
      case JSON.parse(body, symbolize_names: true)
      in { objects: Array => objects } => reply
        scopes_by_object = Hash.new { |scopes, object_id| scopes[object_id] = [] }
        # evilution:equivalent: the block's value is unused, so map does the same
        changes.each { |object_id, scope| scopes_by_object[object_id] << scope }
        # evilution:equivalent: ids are strings, so flat_map gives the same list
        ids = objects.map { |object| object[:id] }
        reply[:objectScopes] = scopes_by_object.slice(*ids)
        JSON.dump(reply)
      else
        body
      end
    # evilution:equivalent: JSON.parse raises nothing else for a string
    rescue JSON::ParserError
      body
    end

    def outcome_headers(status, scopes, conflict_by)
      outcome = if applied?(status)
                  "applied"
                else
                  "rejected"
                end
      headers = JSON_HEADERS.merge(OUTCOME_HEADER => outcome)
      headers[SCOPES_HEADER] = scopes unless scopes.empty?
      headers[CONFLICT_HEADER] = URI.encode_uri_component(conflict_by) if conflict_by
      headers
    end
  end
end
