# frozen_string_literal: true

module Notifications
  module Inbox
    # Shared by MarkRead and MarkAllRead, for the `{ id: ... }` rows the DB
    # gives back: each flipped row is announced, and the answer carries them
    module Broadcast
      class << self
        def fan_out(rows)
          rows.each { |row| Broadcaster.object_changed("notification", row[:id]) }
        end

        # The rows as they now are, for the answer: the client shows that
        # copy until the change is confirmed
        def as_pool(rows)
          pool = PoolSerializer.new
          pool.add(:notification, rows.filter_map { |row| Notification.find(row[:id]) })
          { objects: pool.to_a }
        end
      end
    end
  end
end
