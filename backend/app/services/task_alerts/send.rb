# frozen_string_literal: true

module TaskAlerts
  # Sends a reminder's push, from the job Schedule queued for its moment. It
  # reads everything again and sends nothing if the world moved on: the
  # reminder is gone (removed, its task deleted, its person left), the task
  # is done or lost its due date, the workspace no longer uses tasks, or the
  # moment is no longer the one the job was queued for. A moment still ahead
  # is queued again, as new time zone rules can move it without anything
  # rescheduling. Nobody reads the Failure; the job simply stops.
  module Send
    class << self
      def call(task_alert_id:, fire_at:)
        Success()
          .bind { TaskAlert.find_result(task_alert_id) }
          .bind { |alert| TaskItem.find_result(alert.task_item_id).fmap { |item| { alert: alert, item: item } } }
          .bind { |ctx| still_pending(ctx) }
          .bind { |ctx| Workspace.find_result(ctx[:alert].workspace_id).fmap { |workspace| ctx.merge(workspace: workspace) } }
          .bind { |ctx| uses_tasks(ctx) }
          .bind { |ctx| still_due_at(ctx, fire_at) }
          .bind { |ctx| TaskList.find_result(ctx[:item].task_list_id).fmap { |list| ctx.merge(list: list) } }
          .bind { |ctx| deliver(ctx) }
      end

      private

      def still_pending(ctx)
        item = ctx[:item]
        if item.due.nil?
          Failure(:no_due)
        elsif item.completed_at
          Failure(:completed)
        else
          Success(ctx)
        end
      end

      # With tasks switched off, the reminder couldn't be seen or removed
      def uses_tasks(ctx)
        if ctx[:workspace].features.include?("tasks")
          Success(ctx)
        else
          Failure(:no_tasks)
        end
      end

      def still_due_at(ctx, fire_at)
        at = Schedule.fire_at_for(ctx[:alert], ctx[:item], ctx[:workspace])
        if at.iso8601 == fire_at
          Success(ctx)
        elsif at > Time.now
          Schedule.call(alert: ctx[:alert])
          Failure(:requeued)
        else
          Failure(:moved)
        end
      end

      # Raises when it fails, so the worker tries again. The transaction keeps
      # that from repeating what the failed attempt already did.
      def deliver(ctx)
        alert, item, list = ctx.values_at(:alert, :item, :list)
        DB.transaction do
          Notifications::Dispatch.call(
            kind: :task_reminder,
            user_id: alert.user_id.to_s,
            workspace_id: alert.workspace_id.to_s,
            data: {
              task_content: item.content,
              task_list_name: list.name,
              tasks_url: APP_CONFIG.frontend_url.path("/tasks", workspace: alert.workspace_id.to_s)
            }
          )
        end
        Success()
      end
    end

    # The persisted job, one per reminder, queued for its moment
    class Job < Jobs::Base
      def call(task_alert_id:, fire_at:)
        Send.call(task_alert_id: task_alert_id, fire_at: fire_at)
      end
    end
  end
end
