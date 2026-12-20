# frozen_string_literal: true

module TaskLists
  # Service to bulk-delete completed items from a task list: the ones the
  # member saw, or, from a client that sends none, all of them.
  module ClearCompleted
    class << self
      def call(task_list_id:, membership:, ids: nil)
        Auditable.around(
          service: "TaskLists::ClearCompleted",
          actor: membership,
          subject_type: "task_list",
          subject_id: task_list_id
        ) do
          Success()
            .bind { TaskList.find_result(task_list_id) }
            .bind { |task_list| TaskListPolicy.enforce(:edit, task_list, membership: membership) }
            .bind { |task_list| clear_completed(task_list, ids) }
        end
      end

      private

      def clear_completed(task_list, ids)
        completed_items = TaskItem.for_task_list(task_list.id).select { |item| chosen?(item, ids) }
        deleted = []

        DB.transaction do
          unless completed_items.empty?
            ids = completed_items.map(&:id)
            deleted = completed_items.map { |item| { objectType: "taskItem", id: item.id.to_s } }
            DB[:task_items].where(id: ids).delete
          end
        end

        Success({ deleted: deleted })
      end

      # Only what's still completed, whatever the member saw
      def chosen?(item, ids)
        if ids.nil?
          !item.completed_at.nil?
        else
          !item.completed_at.nil? && ids.include?(item.id.to_s)
        end
      end
    end
  end
end
