# frozen_string_literal: true

module TaskLists
  # When a repeating task comes back (doc/tasks/scope.md). The rule is a
  # JSCalendar RecurrenceRule in the subset TaskLists::Validators accepts:
  # each names its own day (byDay, byMonthDay, byMonth), so the next date
  # follows from the rule and the due date of the task just done. A day a
  # month lacks falls back to the month's last (skip: backward).
  #
  # From the due date, missed occurrences are skipped: the next one is the
  # first after the old due date that isn't before today. From completion,
  # it is the interval after the day it was done. Either keeps the time of
  # day. Dates are civil dates in the workspace's time zone.
  #
  # frontend/src/components/tasks/taskRepeat.ts is its twin; both check
  # spec/fixtures/task_recurrence.json.
  module Recurrence
    WEEKDAYS = %w[mo tu we th fr sa su].freeze

    class << self
      def next_due(due:, rule:, repeat_from:, completed_on:, today:)
        date = Date.iso8601(due[0, 10])
        time_of_day = due[10..]
        next_date =
          if repeat_from == "completion"
            after(completed_on, rule["frequency"], interval(rule), completed_on.day)
          else
            first_from(date, rule, today)
          end
        "#{next_date.iso8601}#{time_of_day}"
      end

      private

      def interval(rule)
        rule["interval"] || 1
      end

      def first_from(date, rule, today)
        candidate = following(date, rule)
        candidate = following(candidate, rule) while candidate < today
        candidate
      end

      # The occurrence after `date` in the series the rule describes
      def following(date, rule)
        case rule["frequency"]
        when "daily" then date + interval(rule)
        when "weekly" then following_weekly(date, weekdays(rule), interval(rule))
        when "monthly" then following_monthly(date, rule["byMonthDay"].first, interval(rule))
        else following_yearly(date, rule["byMonth"].first.to_i, rule["byMonthDay"].first, interval(rule))
        end
      end

      # Weeks start on Monday, the standard's default
      def following_weekly(date, days, every)
        later_this_week = ((date.cwday + 1)..7).find { |cwday| days.include?(cwday) }
        if later_this_week
          date + (later_this_week - date.cwday)
        else
          monday = date - (date.cwday - 1) + (7 * every)
          monday + (days.min - 1)
        end
      end

      def following_monthly(date, day, every)
        this_month = on_day(date.year, date.month, day)
        if this_month > date
          this_month
        else
          later = date.next_month(every)
          on_day(later.year, later.month, day)
        end
      end

      def following_yearly(date, month, day, every)
        this_year = on_day(date.year, month, day)
        if this_year > date
          this_year
        else
          on_day(date.year + every, month, day)
        end
      end

      # From completion: the interval after the day it was done
      def after(date, frequency, every, day)
        case frequency
        when "daily" then date + every
        when "weekly" then date + (7 * every)
        when "monthly"
          later = date.next_month(every)
          on_day(later.year, later.month, day)
        else on_day(date.year + every, date.month, day)
        end
      end

      def on_day(year, month, day)
        last = Date.new(year, month, -1).day
        Date.new(year, month, [day, last].min)
      end

      def weekdays(rule)
        rule["byDay"].map { |nday| WEEKDAYS.index(nday["day"]) + 1 }
      end
    end
  end
end
