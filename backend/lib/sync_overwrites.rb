# frozen_string_literal: true

require "digest"

# Overwrite detection (SYNC-G-504, OQ-10). A queued update carries the
# fields it changes as its user saw them (Sync-Base), a long value as its
# SHA-256 digest ({ "sha256": hex }). A field whose value
# had changed since then, and that this mutation replaces, was someone
# else's change made without seeing this one: its author is told what their
# value was. The author is whoever set that very value in an update with a
# base (sync_field_authors); a value set any other way has none.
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

    def report(seen, user)
      return if seen.nil?

      after = serialized(seen.entry, seen.id) || {}
      replaced_fields(seen, after).each do |field|
        field_author(seen, field, user).fmap { |author| notify(seen, author, user, field) }
      end
      record_authors(seen, after, user)
    end

    # For a rejected mutation: who set a field it touched since its user saw
    # it, as the likely cause (SYNC-G-604); nil if that is unknown
    def conflict_author_name(seen, user)
      return nil if seen.nil?

      changed = seen.values.keys.reject { |field| seen?(seen.before[field.to_sym], seen.values[field]) }
      author = changed.lazy.filter_map { |field| field_author(seen, field, user).value_or(nil) }.first
      if author
        DB[:users].where(id: author).get(:name) || "Someone"
      end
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

    def replaced_fields(seen, after)
      seen.values.keys.select do |field|
        prior = seen.before[field.to_sym]
        !seen?(prior, seen.values[field]) && after[field.to_sym] != prior
      end
    end

    # Who set the field's value before this mutation, if it is someone else
    # who can still see the object
    def field_author(seen, field, user)
      author = DB[:sync_field_authors]
               .where(object_type: seen.entry.key, object_id: seen.id, field: field.to_s,
                      value_digest: value_digest(seen.before[field.to_sym])
               )
               .get(:user_id)&.to_s
      if author && author != user.id.to_s && member?(seen.workspace_id, author)
        Success(author)
      else
        Failure(:no_other_author)
      end
    end

    def record_authors(seen, after, user)
      changed = seen.values.keys.reject { |field| after[field.to_sym] == seen.before[field.to_sym] }
      changed.each do |field|
        value = after[field.to_sym]
        DB[:sync_field_authors]
          .insert_conflict(target: %i[object_type object_id field],
                           update: { user_id: user.id, value_digest: value_digest(value), set_at: Sequel::CURRENT_TIMESTAMP }
                          )
          .insert(object_type: seen.entry.key, object_id: seen.id, field: field.to_s, user_id: user.id,
                  value_digest: value_digest(value)
          )
      end
    end

    def value_digest(value)
      Digest::SHA256.hexdigest(JSON.dump(value))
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

    # Its own slot: a serializer may add an object's children before it
    def serialized(entry, object_id)
      object = Object.const_get(entry.model).find(object_id)
      if object
        pool = PoolSerializer.new.tap { |p| p.add(entry.key, [object]) }
        pool.to_a.find { |slot| slot[:objectType] == entry.client_type && slot[:id].to_s == object_id }
      end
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
