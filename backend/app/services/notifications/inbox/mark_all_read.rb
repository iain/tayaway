# frozen_string_literal: true

module Notifications
  module Inbox
    # Marks the user's notifications they saw read, `ids` naming them: sent
    # from the offline queue it may arrive long after, and what came in
    # since stays unread. Broadcasts each row that was actually flipped, so
    # other devices/tabs sync. Rows that were already read don't trigger a
    # broadcast — the DB primitive only returns ids whose read_at moved.
    module MarkAllRead
      class << self
        def call(user_id:, ids:)
          affected = Notification.mark_all_read(user_id, ids)
          Broadcast.fan_out(affected)
          Success(Broadcast.as_pool(affected))
        end
      end
    end
  end
end
