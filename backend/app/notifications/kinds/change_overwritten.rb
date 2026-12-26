# frozen_string_literal: true

module Notifications
  module Kinds
    # Sent when someone's change replaced a value this user had set, without
    # having seen it (SYNC-G-504, OQ-10): what the user's value was and who
    # replaced it, so they can put it back. In-app only.
    module ChangeOverwritten
      class << self
        def key = :change_overwritten
        def default_channels = %i[in_app]
        def supported_channels = %i[in_app]

        def in_app_payload(object_label:, field_label:, your_value:, by_name:, href:, **)
          {
            title: "#{by_name} changed #{object_label} after you",
            body: body(field_label, your_value),
            href: href
          }
        end

        private

        def body(field_label, your_value)
          if your_value.empty?
            "You had cleared the #{field_label}."
          else
            "Your #{field_label} was “#{your_value}”."
          end
        end
      end
    end
  end
end
