# frozen_string_literal: true

# Overwrite detection (SYNC-G-504, OQ-10). A queued update carries the
# fields it changes as its user saw them (Sync-Base). A field whose value
# had changed since then, and that this mutation replaces, was someone
# else's change made without seeing this one: its author is told what their
# value was.
module SyncOverwrites
  HEADER = "HTTP_SYNC_BASE"

  Seen = Data.define(:entry, :id, :values, :before)

  class << self
    # What the object looked like before the mutation, if the request says
    # what its user saw. Only for an object in a workspace the user belongs
    # to: the header is the client's word and must not reach elsewhere.
    def before(request, user)
      raw = request.env[HEADER]
      return nil if raw.nil? || raw.empty?

      base = JSON.parse(URI.decode_www_form_component(raw))
      entry = ObjectRegistry::BY_CLIENT_TYPE[base["objectType"]]
      id = base["objectId"].to_s
      return nil unless entry && base["values"].is_a?(Hash) && UUID::REGEX.match?(id)

      before = serialized(entry, id)
      return nil unless before && member?(before[:workspaceId], user.id)

      Seen.new(entry: entry, id: id, values: base["values"], before: before)
    rescue JSON::ParserError, ArgumentError
      nil
    end

    def report(seen, user, client_id)
      return if seen.nil? || seen.before.nil?

      after = serialized(seen.entry, seen.id) || {}
      replaced = seen.values.select do |field, value|
        prior = seen.before[field.to_sym]
        prior != value && after[field.to_sym] != prior
      end
      return if replaced.empty?

      author = last_author(seen, client_id)
      # Only someone who can still see the object
      return if author.nil? || author == user.id.to_s || !member?(seen.before[:workspaceId], author)

      replaced.each_key { |field| notify(seen, author, user, field) }
    end

    # For a rejected mutation: who changed the fields it touched since its
    # user saw them, as the likely cause (SYNC-G-604); nil if nobody did
    def conflict_author_name(seen, user, client_id)
      return nil if seen.nil? || seen.before.nil?

      changed = seen.values.any? { |field, value| seen.before[field.to_sym] != value }
      author = changed ? last_author(seen, client_id) : nil
      return nil if author.nil? || author == user.id.to_s || !member?(seen.before[:workspaceId], author)

      DB[:users].where(id: author).get(:name) || "Someone"
    end

    private

    def member?(workspace_id, user_id)
      !workspace_id.nil? && !WorkspaceMembership.find_by_workspace_and_user(workspace_id.to_s, user_id.to_s).nil?
    end

    def serialized(entry, object_id)
      object = Object.const_get(entry.model).find(object_id)
      object && PoolSerializer.new.tap { |pool| pool.add(entry.key, [object]) }.to_a.first
    end

    # The user whose client made the object's latest logged change before
    # this mutation's own
    def last_author(seen, own_client_id)
      client_id = DB[:sync_changes]
                  .where(object_type: seen.entry.key, object_id: seen.id)
                  .exclude(client_id: nil)
                  .exclude(client_id: own_client_id)
                  .reverse(:seq).get(:client_id)
      client_id && DB[:sync_clients].where(client_id: client_id).get(:user_id)&.to_s
    end

    def notify(seen, author, user, field)
      Notifications::Dispatch.call(
        kind: :change_overwritten,
        user_id: author,
        workspace_id: seen.before[:workspaceId],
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
