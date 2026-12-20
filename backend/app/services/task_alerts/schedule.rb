# frozen_string_literal: true

module TaskAlerts
  # Queues the push for a reminder at the moment it fires: the task's due
  # date moved by the trigger's offset, read in the workspace's time zone.
  # Called whenever that moment may have changed: the reminder was set, the
  # due date moved, or the workspace's zone changed. Each call drops the
  # reminder's pending job first, so only one is ever waiting; Send checks the
  # moment again when it runs, for a job already in flight.
  module Schedule
    JOB_CLASS = "TaskAlerts::Send::Job"

    class << self
      def call(alert:)
        DB.transaction do
          take_turn(alert)
          cancel(alert)
          Success()
            .bind { TaskItem.find_result(alert.task_item_id) }
            .bind { |item| pending(item) }
            .bind { |item| Workspace.find_result(alert.workspace_id).fmap { |workspace| [item, workspace] } }
            .bind { |(item, workspace)| enqueue(alert, item, workspace) }
        end
      end

      def for_task_item(task_item_id)
        TaskAlert.for_task_item(task_item_id).each { |alert| call(alert: alert) }
      end

      def for_workspace(workspace_id)
        TaskAlert.for_workspace(workspace_id).each { |alert| call(alert: alert) }
      end

      # The moment a reminder fires. Weeks and days are calendar days, so a
      # day before 09:00 is 09:00 whatever the clocks did; hours and minutes
      # are exact, as JSCalendar has it. A due date without a time is a day,
      # not a moment, so there the whole offset is read on the wall clock:
      # "on the day at 09:00" stays 09:00 on the day the clocks change.
      def fire_at(due:, show_without_time:, offset:, zone:)
        date = Date.iso8601(due[0, 10]) + offset.nominal_days
        hour = due[11, 2].to_i
        min = due[14, 2].to_i
        if show_without_time
          wall_clock = Time.utc(date.year, date.month, date.day, hour, min) + offset.exact_seconds
          Timezones.resolve(date: wall_clock.to_date, hour: wall_clock.hour, min: wall_clock.min, zone: zone)
        else
          Timezones.resolve(date: date, hour: hour, min: min, zone: zone) + offset.exact_seconds
        end
      end

      def fire_at_for(alert, item, workspace)
        fire_at(due: item.due, show_without_time: item.show_without_time, offset: alert.offset, zone: workspace.timezone)
      end

      private

      # A reminder fires for a task that has a due date and isn't done
      def pending(item)
        if item.due.nil?
          Failure(:no_due)
        elsif item.completed_at
          Failure(:completed)
        else
          Success(item)
        end
      end

      def enqueue(alert, item, workspace)
        at = fire_at_for(alert, item, workspace)
        if at > Time.now
          Jobs::Queue.enqueue(
            job_class: JOB_CLASS,
            args: { task_alert_id: alert.id.to_s, fire_at: at.iso8601 },
            scheduled_at: at
          )
          Success(at)
        else
          Failure(:past)
        end
      end

      # Two schedules of one reminder at once would each drop the other's
      # waiting job and queue their own, and it would go off twice
      def take_turn(alert)
        DB[:task_alerts].where(id: alert.id).for_update.first
      end

      # A job already in flight (locked by a worker) is left alone: Send
      # sees its moment no longer matches and sends nothing.
      def cancel(alert)
        DB[Jobs::Queue::TABLE]
          .where(job_class: JOB_CLASS, locked_at: nil)
          .where(Sequel.lit("args ->> 'task_alert_id' = ?", alert.id.to_s))
          .delete
      end
    end
  end
end
