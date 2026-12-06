# frozen_string_literal: true

# Overwrite detection (SYNC-G-504, OQ-10). A queued update carries the
# fields it changes as its user saw them (Sync-Base), a long value as its
# SHA-256 digest ({ "sha256": hex }). A field whose value
# had changed since then, and that this mutation replaces, was someone
# else's change made without seeing this one: its author is told what their
# value was.
module SyncOverwrites
  HEADER = "HTTP_SYNC_BASE"

  Seen = Data.define(:entry, :id, :workspace_id, :values, :before)

  class << self
    # What the object looked like before the mutation, if the request says
    # what its user saw. Only for an object in a workspace the user belongs
    # to: the header is the client's word and must not reach elsewhere.
    def before(request, user)
      raw = request.env[HEADER]
      return nil if raw.nil? || raw.empty?

      Success()
        .bind { parse_base(raw) }
        .bind { |base| seen_by(base, user) }
        .value_or(nil)
    end

    def report(seen, user, client_id)
      return if seen.nil?

      Success()
        .bind { replaced_fields(seen) }
        .bind { |replaced| other_author(seen, user, client_id).fmap { |author| [author, replaced] } }
        .fmap { |(author, replaced)| replaced.each_key { |field| notify(seen, author, user, field) } }
    end

    # For a rejected mutation: who changed the fields it touched since its
    # user saw them, as the likely cause (SYNC-G-604); nil if nobody did
    def conflict_author_name(seen, user, client_id)
      return nil if seen.nil?

      Success()
        .bind { changed_since_seen(seen) }
        .bind { other_author(seen, user, client_id) }
        .fmap { |author| DB[:users].where(id: author).get(:name) || "Someone" }
        .value_or(nil)
    end

    private

    def parse_base(raw)
      base = JSON.parse(URI.decode_www_form_component(raw))
      entry = ObjectRegistry::BY_CLIENT_TYPE[base["objectType"]]
      id = base["objectId"].to_s
      if entry && base["values"].is_a?(Hash) && UUID::REGEX.match?(id)
        Success({ entry: entry, id: id, values: base["values"] })
      else
        Failure(:invalid_base)
      end
    rescue JSON::ParserError, ArgumentError
      Failure(:invalid_base)
    end

    def seen_by(base, user)
      workspace_id = workspace_of(base[:entry], base[:id])
      before = serialized(base[:entry], base[:id])
      if before && member?(workspace_id, user.id)
        Success(Seen.new(**base, workspace_id: workspace_id, before: before))
      else
        Failure(:not_visible)
      end
    end

    # From the row, since not every serialized object names its workspace
    def workspace_of(entry, object_id)
      table = Object.const_get(entry.model).table_name
      if entry.key == "workspace"
        DB[table].where(id: object_id).get(:id)&.to_s
      else
        DB[table].where(id: object_id).get(:workspace_id)&.to_s
      end
    end

    def replaced_fields(seen)
      after = serialized(seen.entry, seen.id) || {}
      replaced = seen.values.select do |field, value|
        prior = seen.before[field.to_sym]
        !seen?(prior, value) && after[field.to_sym] != prior
      end
      if replaced.empty?
        Failure(:nothing_replaced)
      else
        Success(replaced)
      end
    end

    def changed_since_seen(seen)
      if seen.values.any? { |field, value| !seen?(seen.before[field.to_sym], value) }
        Success()
      else
        Failure(:unchanged)
      end
    end

    # The last author, if it is someone else who can still see the object
    def other_author(seen, user, client_id)
      author = last_author(seen, client_id)
      if author && author != user.id.to_s && member?(seen.workspace_id, author)
        Success(author)
      else
        Failure(:no_other_author)
      end
    end

    # Whether the user saw this value: a long one comes as its digest, to
    # keep the header line short
    def seen?(value, seen_value)
      if seen_value.is_a?(Hash) && seen_value.key?("sha256")
        value.is_a?(String) && Digest::SHA256.hexdigest(value) == seen_value["sha256"]
      else
        value == seen_value
      end
    end

    def member?(workspace_id, user_id)
      !workspace_id.nil? && !WorkspaceMembership.find_by_workspace_and_user(workspace_id.to_s, user_id.to_s).nil?
    end

    def serialized(entry, object_id)
      object = Object.const_get(entry.model).find(object_id)
      object && PoolSerializer.new.tap { |pool| pool.add(entry.key, [object]) }.to_a.first
    end

    # The user whose client made the object's latest logged change before
    # this mutation's own. Numbers count per scope, so only one is read: the
    # workspace's, where every object in it is logged.
    def last_author(seen, own_client_id)
      client_id = DB[:sync_changes]
                  .where(scope: "workspace:#{seen.workspace_id}", object_type: seen.entry.key, object_id: seen.id)
                  .exclude(client_id: nil)
                  .exclude(client_id: own_client_id)
                  .reverse(:seq).get(:client_id)
      client_id && DB[:sync_clients].where(client_id: client_id).get(:user_id)&.to_s
    end

    def notify(seen, author, user, field)
      Notifications::Dispatch.call(
        kind: :change_overwritten,
        user_id: author,
        workspace_id: seen.workspace_id,
        data: {
          object_label: seen.before[:name] || seen.entry.client_type,
          field_label: field.to_s.gsub(/([A-Z])/, ' \1').downcase,
          your_value: seen.before[field.to_sym].to_s,
          by_name: user.name || "Someone",
          href: APP_CONFIG.frontend_url.to_s
        }
      )
    end
  end
end
