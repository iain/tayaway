# frozen_string_literal: true

# Mutation numbers for queued commands (doc/sync/protocol-redesign.md,
# section 3). A request carrying Sync-Client-ID and Sync-Mutation-ID runs in
# one transaction that holds its client's row lock:
#
# - A number at or below the client's last one is a resend: it gets the
#   stored outcome and changes nothing (SYNC-G-102). A resend arriving while
#   the original still runs waits on the lock, then lands here, so there is
#   no "still in flight" answer.
# - A new number runs the route inside a savepoint, with the sync.* settings
#   the change-log trigger copies into its entries. Success and rejections
#   (4xx) both commit, as without sync headers, so a rejection keeps its
#   audit row; both become the client's last number and its stored
#   outcome. Anything else rolls back entirely, so a retry runs it again.
#
# A client belongs to the user who first used it; another user's request
# with it is refused (SYNC-G-106). Requests without the headers fall
# through to Idempotency.
module SyncMutation
  CLIENT_HEADER = "HTTP_SYNC_CLIENT_ID"
  MUTATION_HEADER = "HTTP_SYNC_MUTATION_ID"
  ACKED_HEADER = "HTTP_SYNC_ACKED_MUTATION_ID"
  OUTCOME_HEADER = "sync-mutation-outcome"
  SCOPES_HEADER = "sync-mutation-scopes"
  # On a rejection: who changed what the mutation touched since its user
  # saw it (SYNC-G-604)
  CONFLICT_HEADER = "sync-conflict-by"
  MUTATING_METHODS = %w[POST PUT PATCH DELETE].freeze
  JSON_HEADERS = { "content-type" => "application/json" }.freeze

  # Rolls back the whole transaction, carrying the route's own response
  # (nil when no route matched) out to the caller
  class Unsettled < StandardError
    attr_reader :response

    def initialize(response)
      super("mutation not settled")
      @response = response
    end
  end

  class << self
    def wrap(request:, user:, &)
      mutation = mutation_of(request, user)
      return yield if mutation.nil?

      client_id, mutation_id = mutation
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      response = begin
        RequestContext.with(sync_mutation: "#{client_id}:#{mutation_id}") do
          locked_transaction(client_id, mutation_id, request, user, &)
        end
      rescue Unsettled => e
        e.response
      end
      log_metrics(response, started)
      # No response: no route matched, so routing goes on as without headers
      throw :halt, response if response
    end

    private

    def locked_transaction(client_id, mutation_id, request, user, &)
      DB.transaction do
        client = lock_client(client_id, user.id)
        if client[:user_id].to_s != user.id.to_s
          [403, JSON_HEADERS.dup, [JSON.dump({ error: "This client belongs to another user" })]]
        else
          forget_acknowledged(client_id, request)
          if mutation_id <= client[:last_mutation_id]
            replay(client_id, mutation_id)
          else
            run(client_id, mutation_id, request, user, &)
          end
        end
      end
    end

    # SYNC-G-1101: how long mutations take, lock wait included, and how
    # they end
    def log_metrics(response, started)
      ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000).round
      if response
        outcome = response[1][OUTCOME_HEADER] || "refused"
        status = response[0]
      else
        outcome = "unrouted"
        status = "none"
      end
      APP_LOGGER.info { "[SyncMetrics] mutation outcome=#{outcome} status=#{status} ms=#{ms}" }
    end

    # [client_id, mutation_id] when the request carries valid sync headers
    def mutation_of(request, user)
      client_id = request.env[CLIENT_HEADER].to_s
      mutation_id = Integer(request.env[MUTATION_HEADER].to_s, 10, exception: false)
      if user && MUTATING_METHODS.include?(request.request_method) && UUID::REGEX.match?(client_id) && mutation_id&.positive?
        [client_id, mutation_id]
      end
    end

    def lock_client(client_id, user_id)
      DB[:sync_clients].insert_conflict.insert(client_id: client_id, user_id: user_id)
      DB[:sync_clients].where(client_id: client_id).for_update.first
    end

    def forget_acknowledged(client_id, request)
      acked = Integer(request.env[ACKED_HEADER].to_s, 10, exception: false)
      DB[:sync_mutation_outcomes].where(client_id: client_id).where { mutation_id <= acked }.delete if acked
    end

    def replay(client_id, mutation_id)
      stored = DB[:sync_mutation_outcomes].where(client_id: client_id, mutation_id: mutation_id).first
      if stored
        status = stored[:response_status]
        [status, outcome_headers(status, stored[:scopes]), [stored[:response_body]]]
      else
        # Acknowledged and forgotten: the client already had the outcome
        [200, JSON_HEADERS.merge(OUTCOME_HEADER => "duplicate"), ["{}"]]
      end
    end

    def run(client_id, mutation_id, request, user)
      settings = "SELECT set_config('sync.client_id', ?, true), set_config('sync.mutation_id', ?, true)"
      DB.run(Sequel.lit(settings, client_id, mutation_id.to_s))
      seen = SyncOverwrites.before(request, user)
      captured = nil
      DB.transaction(savepoint: true) do
        captured = catch(:halt) do
          yield
          nil
        end
        raise Sequel::Rollback if captured.nil? || !settled?(captured[0])
      end
      raise Unsettled, captured unless captured && settled?(captured[0])

      if applied?(captured[0])
        SyncOverwrites.report(seen, user)
      else
        conflict_by = SyncOverwrites.conflict_author_name(seen, user)
        captured[1][CONFLICT_HEADER] = URI.encode_uri_component(conflict_by) if conflict_by
      end

      record(client_id, mutation_id, captured)
    end

    # Applied or rejected: either way the server has decided, and a resend
    # must get the same answer. A 5xx or a route that never halted hasn't.
    def settled?(status)
      applied?(status) || status.between?(400, 499)
    end

    def applied?(status)
      status.between?(200, 299)
    end

    def record(client_id, mutation_id, captured)
      status, _headers, body_parts = captured
      scopes = scopes_changed(client_id, mutation_id)
      body = with_object_scopes(Idempotency.serialise_body(body_parts), client_id, mutation_id)
      DB[:sync_clients].where(client_id: client_id)
                       .update(last_mutation_id: mutation_id, updated_at: Sequel::CURRENT_TIMESTAMP)
      outcome = { client_id: client_id, mutation_id: mutation_id, response_status: status,
                  response_body: body, scopes: scopes }
      DB[:sync_mutation_outcomes].insert(outcome)
      [status, outcome_headers(status, scopes).merge(captured[1].slice(CONFLICT_HEADER)), [body]]
    end

    # Fires the deferred change-log triggers now, at the end of the
    # transaction, so the mutation's entries can be read before commit.
    # The counter locks they take are held until the commit right after.
    def scopes_changed(client_id, mutation_id)
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
      DB[:sync_changes].where(client_id: client_id, mutation_id: mutation_id)
                       .distinct.order(:scope).select_map(:scope).join(",")
    end

    # Adds where each returned object was logged, so the client files it
    # there instead of under the workspace it sent the command from
    def with_object_scopes(body, client_id, mutation_id)
      parsed = parse_json(body)
      if parsed.is_a?(Hash) && parsed["objects"].is_a?(Array)
        ids = parsed["objects"].map { |object| object["id"] }
        JSON.dump(parsed.merge("objectScopes" => object_scopes(client_id, mutation_id).slice(*ids)))
      else
        body
      end
    end

    def object_scopes(client_id, mutation_id)
      DB[:sync_changes].where(client_id: client_id, mutation_id: mutation_id)
                       .distinct.order(:object_id, :scope).select_map(%i[object_id scope])
                       .group_by { |object_id, _scope| object_id.to_s }
                       .transform_values { |entries| entries.map(&:last) }
    end

    def parse_json(body)
      JSON.parse(body)
    rescue JSON::ParserError
      nil
    end

    def outcome_headers(status, scopes)
      outcome = "rejected"
      outcome = "applied" if applied?(status)
      headers = JSON_HEADERS.merge(OUTCOME_HEADER => outcome)
      headers[SCOPES_HEADER] = scopes unless scopes.empty?
      headers
    end
  end
end
