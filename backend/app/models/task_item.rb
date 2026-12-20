# frozen_string_literal: true

# Read-only TaskItem model. `due` and `show_without_time` follow JSCalendar's
# Task: `due` is a LocalDateTime ("2027-01-15T09:30:00"), read in the
# workspace's time zone.
class TaskItem < Data.define(
  :id, :task_list_id, :user_id, :content, :completed_at, :position, :due, :show_without_time,
  :assignee_user_id, :completed_by_user_id, :recurrence_rules, :repeat_from, :description, :created_at, :updated_at
)
  LOCAL_DATE_TIME = "%Y-%m-%dT%H:%M:%S"

  class << self
    include Findable
    include ManyFindable

    def find(id)
      dataset.where(id: id).first
    end

    def for_task_list(task_list_id)
      dataset.where(task_list_id: task_list_id).order(:position, :created_at, :content, :id).all
    end

    def for_task_lists(task_list_ids)
      return [] if task_list_ids.empty?

      dataset.where(task_list_id: task_list_ids).order(:task_list_id, :position, :created_at, :content, :id).all
    end

    def changed_since(workspace_id, since)
      dataset
        .join(:task_lists, id: :task_list_id)
        .where(Sequel[:task_lists][:workspace_id] => workspace_id)
        .where(Sequel.lit("task_items.updated_at > ?", since))
        .select_all(:task_items)
        .all
    end

    def max_position(task_list_id)
      DB[:task_items].where(task_list_id: task_list_id).max(:position).to_f
    end

    private

    def dataset
      DB[:task_items].with_row_proc(method(:from_row))
    end

    def from_row(row)
      new(
        id: UUID.new(row[:id]),
        task_list_id: UUID.new(row[:task_list_id]),
        user_id: row[:user_id] ? UUID.new(row[:user_id]) : nil,
        content: row[:content],
        completed_at: row[:completed_at],
        position: row[:position].to_f,
        due: row[:due]&.strftime(LOCAL_DATE_TIME),
        show_without_time: row[:show_without_time],
        assignee_user_id: row[:assignee_user_id]&.then { UUID.new(it) },
        completed_by_user_id: row[:completed_by_user_id]&.then { UUID.new(it) },
        # Plain arrays and hashes, as the client sends them
        recurrence_rules: row[:recurrence_rules]&.then { JSON.parse(it.to_json) },
        repeat_from: row[:repeat_from],
        description: row[:description],
        created_at: row[:created_at],
        updated_at: row[:updated_at]
      )
    end
  end
end
