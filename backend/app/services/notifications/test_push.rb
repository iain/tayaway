# frozen_string_literal: true

module Notifications
  # Fires a synthetic push to the device that asks for it, by the endpoint of
  # its subscription. An older client doesn't send that, and gets one on every
  # device of the user.
  # Delivery is synchronous so any failure (expired subscription, push
  # service rejected the request, VAPID misconfigured) surfaces in the
  # response — the whole point of the test button is to tell the user
  # whether push is actually working, which a fire-and-forget queue path
  # can't do.
  module TestPush
    PAYLOAD = {
      title: "Test from Tayaway",
      body: "Push notifications are working on this device.",
      href: "/settings/notifications"
    }.freeze

    # In seconds. Together less than the client waits for an answer (see
    # `DEFAULT_TIMEOUT_MS` in the frontend's API client).
    TIMEOUTS = { open_timeout: 4, ssl_timeout: 4, read_timeout: 6 }.freeze

    class << self
      def call(user_id:, endpoint: nil)
        Success()
          .bind { ensure_configured }
          .bind { fetch_subscriptions(user_id, endpoint) }
          .bind { |subs| dispatch(subs) }
      end

      private

      def ensure_configured
        if Notifications::Channels::Push.configured?
          Success()
        else
          Failure(ServiceError.validation("Push isn't configured on this server."))
        end
      end

      def fetch_subscriptions(user_id, endpoint)
        subs = PushSubscription.for_user(user_id)
        if endpoint
          subs = subs.select { |sub| sub.endpoint == endpoint }
          missing = "This device wasn't registered for push. Check that push is on and try again."
        else
          missing = "No push devices registered for this account."
        end

        if subs.any?
          Success(subs)
        else
          Failure(ServiceError.validation(missing))
        end
      end

      def dispatch(subscriptions)
        payload = JSON.generate(PAYLOAD)
        delivered = 0
        last_error = nil
        subscriptions.each do |sub|
          deliver_to_one(sub, payload)
          delivered += 1
        rescue WebPush::ExpiredSubscription, WebPush::InvalidSubscription
          # The browser revoked this subscription; clean it up so the
          # next test doesn't keep tripping over a dead row.
          PushSubscription.delete_endpoint(sub.endpoint)
        rescue WebPush::ResponseError => e
          APP_LOGGER.warn { "[TestPush] Refused by #{e.message}" }
          last_error = "#{e.host} answered with status #{e.response.code}."
        rescue Timeout::Error
          last_error = "the push service didn't answer in time."
        rescue StandardError => e
          last_error = "#{e.class}: #{e.message}"
        end

        if delivered.positive?
          Success({ devices: delivered })
        else
          Failure(ServiceError.validation(failure_message(last_error)))
        end
      end

      def deliver_to_one(sub, payload)
        Notifications::Channels::Push.send_message(**sub.delivery_args, payload: payload, **TIMEOUTS)
      end

      def failure_message(last_error)
        if last_error
          "Push delivery failed: #{last_error}"
        else
          "Your push subscription was expired and has been cleaned up. Re-enable push and try again."
        end
      end
    end
  end
end
