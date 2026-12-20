# frozen_string_literal: true

module TaskLists
  # Service to add an item to a task list.
  module AddItem
    class << self
      # evilution:equivalent: re-evaluating the file in place keeps the first include
      include ::LengthValidation
      # evilution:equivalent: re-evaluating the file in place keeps the first include
      include ::TaskLists::Validators

      def call(task_list_id:, membership:, content:, id: nil, assignee_user_id: nil)
        Auditable.around(
          service: "TaskLists::AddItem",
          actor: membership,
          subject_type: "task_item",
          subject_id: id
        ) do
          # evilution:equivalent: a chain starts from Success() by convention, and every member may add items
          Success()
            .bind { TaskList.find_result(task_list_id) }
            # evilution:equivalent: every member may add items
            .bind { |task_list| TaskListPolicy.enforce(:create_task_item, task_list, membership: membership) }
            .bind { |task_list| ClientId.unused(TaskItem, id).fmap { task_list } }
            .bind { |task_list| validate_assignee(assignee_user_id, task_list.workspace_id).fmap { task_list } }
            .bind { |task_list| validate_content(content).fmap { |valid_content| [task_list, valid_content] } }
            .bind do |(task_list, valid_content)|
              add_item(task_list, membership, { content: valid_content, id: id, assignee_user_id: assignee_user_id })
            end
        end
      end

      # evilution:equivalent: nothing outside calls these
      private

      def validate_content(content)
        validate_length(content, max: ValidationLimits::MEDIUM_TEXT, field: "Content", required: true)
      end

      def add_item(task_list, membership, attributes)
        content, id, assignee_user_id = attributes.values_at(:content, :id, :assignee_user_id)
        item_id = id || SecureRandom.uuid

        now = Time.now
        DB[:task_items].insert(
          id: item_id,
          task_list_id: task_list.id,
          user_id: membership.user_id,
          content: content,
          assignee_user_id: assignee_user_id,
          position: TaskItem.max_position(task_list.id) + 1.0,
          created_at: now,
          updated_at: now
        )

        item = TaskItem.find(item_id)
        pool = PoolSerializer.new(membership: membership)
        pool.add(:task_item, item)

        Success({ objects: pool.to_a })
      end
    end
  end
end
