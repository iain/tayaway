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
    # A year typed short (0026) is a slip, and a repeat would step from it
    # one day at a time
    DUE_YEARS = (1900..2999)
    RULE_KEYS = %w[@type frequency interval byDay byMonthDay byMonth skip].freeze
    FREQUENCIES = %w[daily weekly monthly yearly].freeze

    def validate_due(due, show_without_time)
      return Success() if due == :unset || due.nil?

      if !local_date_time?(due)
        Failure(ServiceError.validation("Due must be a date and time, like 2027-01-15T09:30:00"))
      elsif !DUE_YEARS.cover?(due[0, 4].to_i)
        Failure(ServiceError.validation("Due must be between the years #{DUE_YEARS.min} and #{DUE_YEARS.max}"))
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

    # JSCalendar recurrenceRules, in the subset the app offers: at most one
    # rule, which names its own day, so wider shapes can come later without
    # reshaping tasks. From completion, only how often.
    def validate_recurrence(rules, repeat_from, due)
      if rules == :unset || rules.nil?
        Success()
      elsif due.nil?
        Failure(ServiceError.validation("A repeating task needs a due date"))
      else
        validate_offered(rules, repeat_from)
      end
    end

    private

    def validate_offered(rules, repeat_from)
      if offered_rules?(rules, repeat_from)
        Success()
      else
        Failure(ServiceError.validation("Repeat isn't one the app offers"))
      end
    end

    def offered_rules?(rules, repeat_from)
      if rules.is_a?(Array) && rules.length == 1 && rules.first.is_a?(Hash)
        rule = rules.first
        common = rule["@type"] == "RecurrenceRule" && (rule.keys - RULE_KEYS).empty? &&
                 FREQUENCIES.include?(rule["frequency"]) && offered_interval?(rule["interval"])
        common && offered_day?(rule, repeat_from)
      else
        false
      end
    end

    def offered_interval?(interval)
      interval.nil? || (interval.is_a?(Integer) && interval.between?(1, 99))
    end

    def offered_day?(rule, repeat_from)
      by = rule.slice("byDay", "byMonthDay", "byMonth", "skip")
      if repeat_from == "completion"
        by.empty?
      elsif repeat_from == "due"
        names_its_day?(rule, by)
      else
        false
      end
    end

    def names_its_day?(rule, by)
      case rule["frequency"]
      when "daily" then by.empty?
      when "weekly" then by.keys == ["byDay"] && weekdays?(by["byDay"])
      when "monthly" then by.keys.sort == %w[byMonthDay skip] && month_day?(by, 1, 31)
      else by.keys.sort == %w[byMonth byMonthDay skip] && year_day?(by)
      end
    end

    def weekdays?(days)
      days.is_a?(Array) && !days.empty? && days.uniq.length == days.length &&
        days.all? { |day| day.is_a?(Hash) && day.keys.sort == %w[@type day] && day["@type"] == "NDay" && TaskRecurrence::WEEKDAYS.include?(day["day"]) }
    end

    def month_day?(by, first, last)
      days = by["byMonthDay"]
      by["skip"] == "backward" && days.is_a?(Array) && days.length == 1 &&
        days.first.is_a?(Integer) && days.first.between?(first, last)
    end

    # 29 February is allowed; other years fall back to the 28th
    def year_day?(by)
      months = by["byMonth"]
      if months.is_a?(Array) && months.length == 1 && %w[1 2 3 4 5 6 7 8 9 10 11 12].include?(months.first)
        month_day?(by, 1, Date.new(2028, months.first.to_i, -1).day)
      else
        false
      end
    end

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
