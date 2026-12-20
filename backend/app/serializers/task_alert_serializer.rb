# frozen_string_literal: true

class TaskAlertSerializer
  class << self
    def serialize_batch(task_alerts, pool:)
      task_alerts.map do |alert|
        {
          id: alert.id.to_s,
          objectType: "taskAlert",
          userId: alert.user_id.to_s,
          workspaceId: alert.workspace_id.to_s,
          taskItemId: alert.task_item_id.to_s,
          trigger: alert.trigger,
          createdAt: alert.created_at.iso8601(3),
          updatedAt: alert.updated_at.iso8601(6)
        }
      end
    end
  end
end
