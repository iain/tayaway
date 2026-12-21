# frozen_string_literal: true

module TaskLists
  # A repeating task, once done, stays done as history, without its rule,
  # and comes back as a new task: the same text, note, list, assignee and rule,
  # due on the rule's next date (TaskRecurrence), under the id the app
  # chose so it shows offline too. Reminders count from the due date, so
  # they move on to it. Runs inside UpdateItem's transaction.
  module Repeat
    class << self
      # The new task; `done` is the task just marked done
      def call(done:, next_id:, time_zone:)
        DB[:task_items].where(id: done.id).update(recurrence_rules: nil, repeat_from: nil)

        today = Timezones.today(time_zone)
        id = next_id || SecureRandom.uuid
        now = Time.now
        DB[:task_items].insert(
          id: id,
          task_list_id: done.task_list_id.to_s,
          user_id: done.user_id&.to_s,
          content: done.content,
          description: done.description,
          position: position_after(done),
          due: TaskRecurrence.next_due(due: done.due, rule: done.recurrence_rules.first, repeat_from: done.repeat_from,
                                       completed_on: today, today: today
          ),
          show_without_time: done.show_without_time,
          assignee_user_id: done.assignee_user_id&.to_s,
          recurrence_rules: Sequel.pg_jsonb(done.recurrence_rules),
          repeat_from: done.repeat_from,
          created_at: now,
          updated_at: now
        )
        DB[:task_alerts].where(task_item_id: done.id.to_s).update(task_item_id: id)
        TaskAlerts::Schedule.for_task_item(id)
        Success(TaskItem.find(id))
      end

      private

      # Where the done task was: between it and the task after it, so the
      # two never share a position once the done one is undone
      def position_after(done)
        following = DB[:task_items]
                    .where(task_list_id: done.task_list_id.to_s)
                    .where { position > done.position }
                    .min(:position)
        if following
          (done.position + following) / 2
        else
          done.position + 1.0
        end
      end
    end
  end
end
