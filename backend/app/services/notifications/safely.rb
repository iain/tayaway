# frozen_string_literal: true

module Notifications
  # Wraps a notification-dispatch side effect so a failure can't take down
  # the underlying flow that triggered it (e.g. a passkey deletion must
  # not roll back because the change-alert email couldn't be sent).
  #
  # The savepoint is what lets the flow go on: a failed query aborts the
  # transaction the flow runs in, and rescuing the error alone doesn't
  # change that.
  #
  # Behaviour split by environment is deliberate: in production we log
  # and continue, because losing one notification is far better than
  # losing the user's primary action; in test mode we re-raise so spec
  # failures aren't silently masked when notification wiring breaks.
  module Safely
    class << self
      def deliver(context:, &)
        DB.transaction(savepoint: true, &)
      rescue StandardError => e
        APP_LOGGER.error { "[#{context}] notification dispatch failed: #{e.class} - #{e.message}" }
        raise if APP_CONFIG.test?
      end
    end
  end
end
