# frozen_string_literal: true

module Notifications
  module Kinds
    # The reminder a person set on a task ("Remind me"), sent at the moment
    # it fires (TaskAlerts::Send). Only they get it. Push is the point; the
    # in-app bell is the fallback. No email, as for chore reminders: a
    # reminder is for now.
    module TaskReminder
      class << self
        def key = :task_reminder
        def default_channels = %i[push in_app]
        def supported_channels = %i[push in_app]

        def in_app_payload(task_content:, task_list_name:, tasks_url:, **)
          {
            title: task_content,
            body: "Reminder from #{task_list_name}",
            href: tasks_url
          }
        end
      end
    end
  end
end
