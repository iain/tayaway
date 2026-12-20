# frozen_string_literal: true

# A person's reminder on a task, after JSCalendar's Alert. `trigger` is an
# OffsetTrigger relative to the task's `due` ("relativeTo": "end"), stored as
# the standard's JSON object.
class TaskAlert < Data.define(:id, :user_id, :workspace_id, :task_item_id, :trigger, :created_at, :updated_at)
  class << self
    include Findable
    include ManyFindable

    def find(id)
      dataset.where(id: id).first
    end

    def for_user(user_id)
      dataset.where(user_id: user_id).order(:created_at, :id).all
    end

    def for_task_item(task_item_id)
      dataset.where(task_item_id: task_item_id).all
    end

    def for_workspace(workspace_id)
      dataset.where(workspace_id: workspace_id).all
    end

    def find_by_task_item_and_user(task_item_id, user_id)
      dataset.where(task_item_id: task_item_id, user_id: user_id).first
    end

    private

    def dataset
      DB[:task_alerts].with_row_proc(method(:from_row))
    end

    def from_row(row)
      new(
        id: UUID.new(row[:id]),
        user_id: UUID.new(row[:user_id]),
        workspace_id: UUID.new(row[:workspace_id]),
        task_item_id: UUID.new(row[:task_item_id]),
        trigger: row[:trigger].to_h,
        created_at: row[:created_at],
        updated_at: row[:updated_at]
      )
    end
  end

  def offset
    SignedDuration.parse(trigger["offset"])
  end
end
