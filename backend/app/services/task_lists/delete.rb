# frozen_string_literal: true

module TaskLists
  # Service to delete a task list (cascades to items in DB).
  module Delete
    class << self
      def call(task_list_id:, membership:)
        Auditable.around(
          service: "TaskLists::Delete",
          actor: membership,
          subject_type: "task_list",
          subject_id: task_list_id
        ) do
          Success()
            .bind { TaskList.find_result(task_list_id) }
            .bind { |task_list| TaskListPolicy.enforce(:delete, task_list, membership: membership) }
            .bind { |task_list| delete_task_list(task_list) }
        end
      end

      private

      def delete_task_list(task_list)
        list_id = task_list.id
        deleted = []

        DB.transaction do
          # The response lists the items the FK cascade drops, so the caller
          # doesn't have to rely on its local cascade rule alone.
          item_ids = DB[:task_items].where(task_list_id: list_id).select_map(:id)
          if item_ids.any?
            item_ids.each do |item_id|
              deleted << { objectType: "taskItem", id: item_id.to_s }
            end
          end

          DB[:task_lists].where(id: list_id).delete
          deleted << { objectType: "taskList", id: list_id.to_s }
        end

        Success({ deleted: deleted })
      end
    end
  end
end
