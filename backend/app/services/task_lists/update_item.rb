# frozen_string_literal: true

module TaskLists
  # Service to update a task item (content, completion, position, list, due
  # date, assignee, repeat and/or note). A repeating task, done, comes back as a
  # new one (TaskLists::Repeat), with `next_id` if the app gave one.
  module UpdateItem
    class << self
      # evilution:equivalent: re-evaluating the file in place keeps the first include
      include ::TaskLists::Validators
      # evilution:equivalent: re-evaluating the file in place keeps the first include
      include ::LengthValidation

      def call(
        task_list_id:, task_item_id:, membership:,
        # evilution:equivalent: an empty content changes nothing, as nil doesn't
        content: nil,
        completed: nil, position: nil, new_task_list_id: nil,
        # :unset leaves the due date, assignee and repeat alone; nil removes them
        due: :unset, show_without_time: false, assignee_user_id: :unset,
        recurrence_rules: :unset, repeat_from: "due", next_id: nil,
        # JSCalendar's description, the task's note
        description: :unset
      )
        Auditable.around(
          service: "TaskLists::UpdateItem",
          actor: membership,
          subject_type: "task_item",
          subject_id: task_item_id
        ) do
          # evilution:equivalent: a chain starts from Success() by convention
          Success()
            .bind { TaskList.find_result(task_list_id) }
            .bind { |task_list| TaskItem.find_result(task_item_id).fmap { |item| [task_list, item] } }
            .bind { |(task_list, item)| validate_belongs_to_list(item, task_list).fmap { [task_list, item] } }
            # evilution:equivalent: every member may edit every item
            .bind { |(task_list, item)| TaskItemPolicy.enforce(:edit, item, membership: membership).fmap { [task_list, item] } }
            .bind { |(task_list, item)| resolve_target_list(task_list, new_task_list_id).fmap { |target| [item, target] } }
            .bind { |(item, target)| validate_move(item, target, position).fmap { [item, target] } }
            .bind { |(item, target)| validate_length(content, max: ValidationLimits::MEDIUM_TEXT, field: "Content").fmap { [item, target] } }
            .bind { |(item, target)| validate_note(description).fmap { [item, target] } }
            .bind { |(item, target)| validate_due(due, show_without_time).fmap { [item, target] } }
            .bind { |(item, target)| validate_assignee(assignee_user_id, target.workspace_id).fmap { [item, target] } }
            .bind { |(item, target)| validate_repeat(item, recurrence_rules, repeat_from, due, completed).fmap { [item, target] } }
            .bind { |(item, target)| ClientId.unused(TaskItem, next_id, field: "Next id").fmap { [item, target] } }
            .bind do |(item, target)|
              changes = {
                content: content, completed: completed, position: position,
                due: due, show_without_time: show_without_time, assignee_user_id: assignee_user_id,
                recurrence_rules: recurrence_rules, repeat_from: repeat_from, next_id: next_id,
                description: description
              }
              DB.transaction { update_item(item, target, membership, changes) }
            end
        end
      end

      # evilution:equivalent: nothing outside calls these
      private

      def resolve_target_list(source_list, new_task_list_id)
        return Success(source_list) if new_task_list_id.nil?

        target = TaskList.find(new_task_list_id)
        unless target
          return Failure(ServiceError.not_found("Target list not found"))
        end

        unless target.workspace_id == source_list.workspace_id
          return Failure(ServiceError.validation("Target list is in a different workspace"))
        end

        Success(target)
      end

      # SYNC-G-501: an item's list and position are a group that changes
      # together; a position from the old list means nothing in the new one
      def validate_move(item, target_list, position)
        stays = target_list.id == item.task_list_id
        # evilution:equivalent: | agrees with || here, as neither side has side effects
        if stays || position
          Success()
        else
          Failure(ServiceError.validation("A moved item needs a position in its new list"))
        end
      end

      # Against the due date the task will have after this update. A done
      # task is history: only the next one repeats.
      def validate_repeat(item, rules, repeat_from, due, completed)
        if rules.is_a?(Array) && done_after?(item, completed)
          Failure(ServiceError.validation("A done task doesn't repeat"))
        elsif due == :unset
          validate_recurrence(rules, repeat_from, item.due)
        else
          validate_recurrence(rules, repeat_from, due)
        end
      end

      def done_after?(item, completed)
        if completed.nil?
          !item.completed_at.nil?
        else
          completed
        end
      end

      def update_item(item, target_list, membership, changes)
        content, completed, position, due, show_without_time, assignee_user_id =
          changes.values_at(:content, :completed, :position, :due, :show_without_time, :assignee_user_id)
        now = Time.now
        # evilution:equivalent: the row's trigger stamps updated_at on every update
        updates = { updated_at: now }

        updates[:content] = content if content && !content.empty?

        if completed == true
          updates[:completed_at] = now
          updates[:completed_by_user_id] = membership.user_id
        elsif completed == false
          updates[:completed_at] = nil
          updates[:completed_by_user_id] = nil
        end

        updates[:assignee_user_id] = assignee_user_id unless assignee_user_id == :unset
        updates[:description] = note_value(changes[:description]) unless changes[:description] == :unset

        unless due == :unset
          updates[:due] = due
          updates[:show_without_time] = show_without_time
        end

        updates.merge!(repeat_updates(due, changes[:recurrence_rules], changes[:repeat_from]))

        updates[:position] = position unless position.nil?
        updates[:task_list_id] = target_list.id unless target_list.id == item.task_list_id

        updated = rows_to_update(item, position).update(updates)
        if updated.zero?
          Failure(ServiceError.validation("Item does not belong to this list"))
        else
          # A reminder counts from the due date: it goes with it, moves with
          # it, and comes back with a task that isn't done after all
          if due.nil?
            DB[:task_alerts].where(task_item_id: item.id).delete
          elsif due != :unset || completed == false
            TaskAlerts::Schedule.for_task_item(item.id.to_s)
          end
          Success()
            .bind { bring_back(item, target_list, changes) }
            .fmap { |next_item| response(item, next_item, membership) }
        end
      end

      # A repeating task just done comes back as a new one; nil otherwise
      def bring_back(item, target_list, changes)
        done = TaskItem.find(item.id)
        if changes[:completed] == true && item.completed_at.nil? && done.recurrence_rules
          time_zone = Workspace.find(target_list.workspace_id).timezone
          Repeat.call(done: done, next_id: changes[:next_id], time_zone: time_zone)
        else
          Success(nil)
        end
      end

      def response(item, next_item, membership)
        pool = PoolSerializer.new(membership: membership)
        pool.add(:task_item, next_item) if next_item
        pool.add(:task_item, TaskItem.find(item.id))
        { objects: pool.to_a }
      end

      def validate_note(description)
        if description == :unset
          Success()
        elsif description.nil? || description.is_a?(String)
          validate_length(description, max: ValidationLimits::LONG_TEXT, field: "Note")
        else
          Failure(ServiceError.validation("Note must be text"))
        end
      end

      # A note with nothing but whitespace is no note
      def note_value(description)
        if description.nil? || description.strip.empty?
          nil
        else
          description
        end
      end

      # A repeat goes with the due date it counts from
      def repeat_updates(due, rules, repeat_from)
        if due.nil? || rules.nil?
          { recurrence_rules: nil, repeat_from: nil }
        elsif rules == :unset
          {}
        else
          { recurrence_rules: Sequel.pg_jsonb(rules), repeat_from: repeat_from }
        end
      end

      # SYNC-G-507: a position means something only in the list the change
      # was checked against, so it applies only while the item is still
      # there, whatever moved the item since
      def rows_to_update(item, position)
        if position.nil?
          DB[:task_items].where(id: item.id)
        else
          DB[:task_items].where(id: item.id, task_list_id: item.task_list_id)
        end
      end
    end
  end
end
