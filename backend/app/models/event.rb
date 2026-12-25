# frozen_string_literal: true

# Read-only event model.
class Event < Data.define(:id, :workspace_id, :user_id, :name, :description, :start_date, :end_date, :location_name, :location_coordinates, :timezone, :created_at, :updated_at)
  class << self
    include Findable
    include ManyFindable

    def find(id)
      dataset.where(id: id).first
    end

    # Locks it until the transaction ends, so what is checked about the event
    # still holds when it is written (SYNC-G-506). When its poll or
    # answers are locked too, those go first.
    def lock_result(id)
      event = dataset.where(id: id).for_update.first
      if event
        Success(event)
      else
        find_result(id)
      end
    end

    def for_workspace(workspace_id)
      dataset.where(workspace_id: workspace_id).order(:created_at).all
    end

    def changed_since(workspace_id, since)
      dataset.where(workspace_id: workspace_id).where(Sequel.lit("updated_at > ?", since)).all
    end

    def for_workspace_ids(workspace_ids)
      return [] if workspace_ids.empty?

      dataset.where(workspace_id: workspace_ids).order(:created_at).limit(ValidationLimits::QUERY_LIMIT).all
    end

    def for_ids(ids)
      return [] if ids.empty?

      dataset.where(id: ids).all
    end

    private

    def dataset
      DB[:events].with_row_proc(method(:from_row))
    end

    def from_row(row)
      new(
        id: UUID.new(row[:id]),
        workspace_id: UUID.new(row[:workspace_id]),
        user_id: UUID.new(row[:user_id]),
        name: row[:name],
        description: row[:description],
        start_date: row[:start_date],
        end_date: row[:end_date],
        location_name: row[:location_name],
        location_coordinates: PointParser.parse(row[:location_coordinates]),
        timezone: row[:timezone],
        created_at: row[:created_at],
        updated_at: row[:updated_at]
      )
    end
  end
end
