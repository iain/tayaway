# frozen_string_literal: true

module Sync
  # Everything in a user's own scope, the snapshot behind a reset
  # (Sync::Pull) and behind a checksum: every workspace they belong to and
  # their own memberships across them, their notifications and their reminders
  # on tasks. This is what powers the workspace
  # selector and lets cross-workspace events (role changes, removals,
  # workspace renames) merge into the local pool regardless of which
  # workspace the user is looking at.
  #
  # @example
  #   Sync::PersonalSync.call(user_id: "uuid")
  module PersonalSync
    class << self
      # Cap on the notification backlog included here lives on
      # APP_CONFIG.personal_sync_notification_limit. The frontend derives
      # unread-per-workspace badges from these rows, so the limit needs to
      # cover the typical "what's new across all my workspaces" view but
      # doesn't need to be unbounded — older items load on demand from the
      # inbox endpoint.
      def call(user_id:)
        pool = PoolSerializer.new
        pool.add(:workspace, Workspace.for_user(user_id))
        pool.add(:member, WorkspaceMembership.for_user(user_id))
        pool.add(:notification, Notification.for_user(user_id, limit: APP_CONFIG.personal_sync_notification_limit))
        # A client from before reminders drops these as an unknown type, so
        # its divergence check (every six hours at most) resets this scope
        # once each time, until it updates. Cheap enough not to gate on.
        pool.add(:task_alert, TaskAlert.for_user(user_id))
        pool.to_a
      end
    end
  end
end
