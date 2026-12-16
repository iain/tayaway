# frozen_string_literal: true

# Read-only ChoreRoster model.
class ChoreRoster < Data.define(:id, :event_id, :user_id, :created_at, :updated_at)
  class << self
    include Findable
    include ManyFindable

    def find(id)
      dataset.where(id: id).first
    end

    def find_by_event(event_id)
      dataset.where(event_id: event_id).first
    end

    def changed_since(workspace_id, since)
      dataset
        .join(:events, id: :event_id)
        .where(Sequel[:events][:workspace_id] => workspace_id.to_s)
        .where(Sequel.lit("chore_rosters.updated_at > ?", since))
        .select_all(:chore_rosters)
        .all
    end

    private

    def dataset
      DB[:chore_rosters].with_row_proc(method(:from_row))
    end

    def from_row(row)
      new(
        id: UUID.new(row[:id]),
        event_id: UUID.new(row[:event_id]),
        user_id: row[:user_id] ? UUID.new(row[:user_id]) : nil,
        created_at: row[:created_at],
        updated_at: row[:updated_at]
      )
    end
  end
end
