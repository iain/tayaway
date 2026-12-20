# frozen_string_literal: true

module TaskLists
  # Shared validators for TaskLists services.
  module Validators
    def validate_in_workspace(task_list, membership)
      if task_list.workspace_id == membership.workspace_id
        Success(task_list)
      else
        Failure(ServiceError.not_found("Task list not found"))
      end
    end

    def validate_belongs_to_list(item, task_list)
      if item.task_list_id == task_list.id
        Success(item)
      else
        Failure(ServiceError.validation("Item does not belong to this list"))
      end
    end

    # JSCalendar's LocalDateTime: a date and wall-clock time without a zone
    LOCAL_DATE_TIME = /\A(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\z/

    def validate_due(due, show_without_time)
      return Success() if due == :unset || due.nil?

      if !local_date_time?(due)
        Failure(ServiceError.validation("Due must be a date and time, like 2027-01-15T09:30:00"))
      elsif show_without_time && !due.end_with?("T00:00:00")
        Failure(ServiceError.validation("A due date without a time must be at midnight"))
      else
        Success()
      end
    end

    def validate_assignee(assignee_user_id, workspace_id)
      return Success() if assignee_user_id == :unset || assignee_user_id.nil?

      if member_of?(assignee_user_id, workspace_id)
        Success()
      else
        Failure(ServiceError.validation("Assignee must be a member of this workspace"))
      end
    end

    private

    def member_of?(user_id, workspace_id)
      if UUID::REGEX.match?(user_id.to_s)
        !WorkspaceMembership.find_by_workspace_and_user(workspace_id, user_id).nil?
      else
        false
      end
    end

    def local_date_time?(value)
      match = LOCAL_DATE_TIME.match(value.to_s)
      if match && value.is_a?(String)
        year, month, day, hour, minute, second = match.captures.map(&:to_i)
        Date.valid_date?(year, month, day) && hour < 24 && minute < 60 && second < 60
      else
        false
      end
    end
  end
end
