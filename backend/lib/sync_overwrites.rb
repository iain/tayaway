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

  # evilution:equivalent: Seen is only built with keywords, so the order of its members doesn't matter
  Seen = Data.define(:entry, :id, :workspace_id, :values, :before)

  # A field that changes with another, whose notice already tells it
  FOLLOWS = {
    "completedByUserId" => "completedAt",
    "repeatFrom" => "recurrenceRules",
    "userId" => "attendanceId",
    "latitude" => "locationName",
    "longitude" => "locationName"
  }.freeze

  # Fields people know by another name
  LABELS = { "recurrenceRules" => "repeat", "repeatFrom" => "repeat" }.freeze

  # Fields one type of object calls by another name
  LABELS_BY_TYPE = {
    "taskItem" => { "description" => "note" },
    "choreAssignment" => { "attendanceId" => "person", "pinned" => "pin" }
  }.freeze

  # What a repeat counts from, in words
  COUNTS_FROM = { "due" => "counting from the due date", "completion" => "counting from when it’s done" }.freeze

  # How a repeat's frequency reads, once or every N times
  FREQUENCIES = {
    "daily" => %w[daily days],
    "weekly" => %w[weekly weeks],
    "monthly" => %w[monthly months],
    "yearly" => %w[yearly years]
  }.freeze

  # A field holding a user, as `assigneeUserId`: shown as who, not an id
  USER_FIELD = /UserId\z/

  # The column that says which workspace a row is in
  WORKSPACE_COLUMN = Hash.new(:workspace_id).merge("workspace" => :id)

  class << self
    # What the object looked like before the mutation, if the request says
    # what its user saw. Only for an object in a workspace the user belongs
    # to: the header is the client's word and must not reach elsewhere.
    def before(request, user)
      # evilution:equivalent: a chain starts with a bare Success() by convention
      seen = Success()
             .bind { parse_base(request.env[HEADER]) }
             .bind { |base| seen_by(**base, user: user) }
      # evilution:equivalent: value_or without a fallback gives nil
      seen.value_or(nil)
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
      return if seen.nil?

      changed = seen.values.reject { |field, value| seen?(seen.before[field.to_sym], value) }
      # evilution:equivalent: find is detect, and each field gives one Result
      found = changed.keys.map { |field| field_author(seen, field, user) }.find(&:success?)
      if found
        user_name(found.value!)
      end
    end

    private

    def parse_base(raw)
      return Failure() if raw.nil?

      base = JSON.parse(URI.decode_www_form_component(raw))
      # evilution:equivalent: JSON gives plain Hashes
      if base.is_a?(Hash)
        base_of(base)
      else
        Failure()
      end
    # evilution:equivalent: nothing else in the block raises
    rescue JSON::ParserError, ArgumentError
      # Not percent-encoded (ArgumentError), or not JSON
      Failure()
    end

    def base_of(base)
      entry = ObjectRegistry::BY_CLIENT_TYPE[base["objectType"]]
      id = base["objectId"].to_s.downcase
      values = base["values"]
      # evilution:equivalent: JSON gives plain Hashes, and every operand is a boolean or nil
      if entry && values.is_a?(Hash) && UUID::REGEX.match?(id)
        Success({ entry: entry, id: id, values: values })
      else
        Failure()
      end
    end

    # A row that doesn't exist is in no workspace, so it is never seen. The
    # row stays locked until the mutation commits, so a concurrent one
    # judges against this one's values, not the ones both read.
    def seen_by(entry:, id:, values:, user:)
      workspace_id = DB[entry.model_class.table_name].where(id: id).for_update.get(WORKSPACE_COLUMN[entry.key])
      if member?(workspace_id, user.id)
        Success(Seen.new(entry: entry, id: id, workspace_id: workspace_id, values: values, before: serialized(entry, id)))
      else
        Failure()
      end
    end

    def replaced_fields(seen, after)
      # evilution:equivalent: filter is select
      replaced = seen.values.select do |field, value|
        prior = seen.before[field.to_sym]
        # evilution:equivalent: both sides are booleans without side effects, and serialized values of one field share a class
        !seen?(prior, value) && after[field.to_sym] != prior
      end
      replaced.keys.reject { |field| replaced.key?(FOLLOWS[field]) || days_of_no_one_going?(field, seen.before) }
    end

    # Any answer but going clears the days, which nobody chose
    def days_of_no_one_going?(field, before)
      field == "days" && before[:status] != "going"
    end

    # Who set the field's value before this mutation, if it is someone else
    # who can still see the object
    def field_author(seen, field, user)
      author = DB[:sync_field_authors]
               .where(object_type: seen.entry.key, object_id: seen.id, field: field,
                      value_digest: value_digest(seen.before[field.to_sym])
               )
               .get(:user_id)
      # evilution:equivalent: both ids are Strings, and asking about membership early only costs a query
      if author != user.id.to_s && member?(seen.workspace_id, author)
        Success(author)
      else
        Failure()
      end
    end

    def record_authors(seen, after, user)
      values = seen.values.to_h { |field, _seen| [field, after[field.to_sym]] }
      changes = values.reject { |field, value| value == seen.before[field.to_sym] }
      # evilution:equivalent: each row is written on its own, in any order
      changes.each do |field, value|
        DB[:sync_field_authors]
          .insert_conflict(target: %i[object_type object_id field],
                           update: { user_id: user.id, value_digest: value_digest(value), set_at: Sequel::CURRENT_TIMESTAMP }
                          )
          .insert(object_type: seen.entry.key, object_id: seen.id, field: field, user_id: user.id,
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
      # evilution:equivalent: no synced field holds an object, so a value can't equal an object without a digest
      if seen_value.is_a?(Hash) && seen_value["sha256"].is_a?(String)
        # evilution:equivalent: the condition has just found the digest, so fetch finds it too
        Digest::SHA256.hexdigest(digested_text(value)) == seen_value["sha256"]
      else
        value == seen_value
      end
    end

    # Text digests as itself; any other value, such as a list, as its JSON
    def digested_text(value)
      # evilution:equivalent: values come from JSON, where a String is never a subclass
      if value.is_a?(String)
        value
      else
        JSON.generate(value)
      end
    end

    def member?(workspace_id, user_id)
      !WorkspaceMembership.find_by_workspace_and_user(workspace_id, user_id).nil?
    end

    # Found by id: a serializer may add an object's children before it
    def serialized(entry, object_id)
      pool = PoolSerializer.new
      pool.add(entry.key, entry.model_class.find(object_id))
      # evilution:equivalent: every serializer adds the object after its children, and every object has an id
      pool.to_a.find { |object| object[:id] == object_id }
    end

    def shown_value(field, value)
      if field == "recurrenceRules"
        repeat_in_words(value&.first)
      elsif field == "repeatFrom"
        COUNTS_FROM.fetch(value, "no repeat")
      elsif field == "attendanceId"
        attendee_name(value)
      elsif field == "days"
        days_in_words(value)
      elsif value == true
        "on"
      elsif value == false
        "off"
      elsif !USER_FIELD.match?(field)
        value.to_s
      elsif value.nil?
        "nobody"
      else
        user_name(value)
      end
    end

    # No days chosen means all of them
    def days_in_words(days)
      if days.nil?
        "the whole event"
      else
        days.map { |day| day_in_words(day) }.join(", ")
      end
    end

    def day_in_words(day)
      Date.iso8601(day).strftime("%B %-d")
    end

    def attendee_name(attendance_id)
      Attendance.find(attendance_id)&.attendee&.display_name || "Someone"
    end

    def user_name(user_id)
      DB[:users].where(id: user_id).get(:name) || "Someone"
    end

    def repeat_in_words(rule)
      if rule
        once, unit = FREQUENCIES.fetch(rule["frequency"])
        interval = rule["interval"] || 1
        if interval == 1
          once
        else
          "every #{interval} #{unit}"
        end
      else
        "no repeat"
      end
    end

    def field_label(client_type, field)
      labels = LABELS.merge(LABELS_BY_TYPE.fetch(client_type, {}))
      labels.fetch(field) { field.sub(USER_FIELD, "").gsub(/([A-Z])/, ' \1').downcase }
    end

    # A task is known by its text, and an assignment by its chore and day
    def object_label(seen)
      if seen.entry.client_type == "choreAssignment"
        "#{Chore.find(seen.before[:choreId]).name} on #{day_in_words(seen.before[:date])}"
      else
        seen.before[:name] || seen.before[:content] || seen.entry.client_type
      end
    end

    def notify(seen, author, user, field)
      Notifications::Safely.deliver(context: "SyncOverwrites") do
        Notifications::Dispatch.call(
          kind: :change_overwritten,
          user_id: author,
          workspace_id: seen.workspace_id,
          data: {
            object_label: object_label(seen),
            field_label: field_label(seen.entry.client_type, field),
            # evilution:equivalent: a replaced field is one the object has
            your_value: shown_value(field, seen.before[field.to_sym]),
            by_name: user.name || "Someone",
            href: APP_CONFIG.frontend_url.to_s
          }
        )
      end
    end
  end
end
