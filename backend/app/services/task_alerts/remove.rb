# frozen_string_literal: true

module TaskAlerts
  # Removes the member's own reminder on a task. Removing one that isn't
  # there succeeds, so a queued removal that arrives twice is harmless.
  module Remove
    class << self
      include ::TaskLists::Validators

      def call(task_list_id:, task_item_id:, membership:)
        Auditable.around(
          service: "TaskAlerts::Remove",
          actor: membership,
          subject_type: "task_item",
          subject_id: task_item_id
        ) do
          Success()
            .bind { TaskList.find_result(task_list_id) }
            .bind { |task_list| validate_in_workspace(task_list, membership) }
            .bind { |task_list| TaskItem.find_result(task_item_id).fmap { |item| [task_list, item] } }
            .bind { |(task_list, item)| validate_belongs_to_list(item, task_list) }
            .bind { |item| remove(item, membership) }
        end
      end

      private

      # A pending job finds its reminder gone and sends nothing
      def remove(item, membership)
        ids = DB[:task_alerts]
              .where(task_item_id: item.id, user_id: membership.user_id)
              .returning(:id)
              .delete
              .map { |row| row[:id] }
        Success({ deleted: ids.map { |id| { objectType: "taskAlert", id: id } } })
      end
    end
  end
end
