# frozen_string_literal: true

require "web-push"

module Notifications
  module Channels
    # Web push channel: sends a JSON message to every browser subscription
    # the user has registered, via VAPID-signed Web Push. Each delivery
    # runs in its own job so a single dead endpoint doesn't block the
    # others, and the worker's retry/dead-letter machinery applies to
    # each subscription independently.
    #
    # VAPID keys come from `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`
    # env vars; missing keys mean "push is not configured" and the
    # channel quietly no-ops so the rest of the dispatch (email,
    # in-app) still fires. Use `bundle exec rake notifications:vapid`
    # to generate a fresh keypair.
    #
    # A subscription can only be reached with the pair it was made for. To
    # replace the pair, keep the old one as `PREVIOUS_VAPID_PUBLIC_KEY` and
    # `PREVIOUS_VAPID_PRIVATE_KEY` until every device has a new subscription.
    # A device gets one when its user opens the app.
    module Push
      class << self
        def deliver_later(kind_class:, user_id:, data:)
          return unless configured?

          payload = kind_class.respond_to?(:push_payload) ? kind_class.push_payload(**data) : kind_class.in_app_payload(**data)
          subscriptions = PushSubscription.for_user(user_id)
          subscriptions.each do |subscription|
            DeliveryJob.perform_later(
              endpoint: subscription.endpoint,
              p256dh_key: subscription.p256dh_key,
              auth_key: subscription.auth_key,
              vapid_public_key: subscription.vapid_public_key,
              payload: JSON.generate(payload)
            )
          end
        end

        def deliver_now(endpoint:, p256dh_key:, auth_key:, vapid_public_key:, payload:)
          send_message(
            endpoint: endpoint,
            p256dh_key: p256dh_key,
            auth_key: auth_key,
            vapid_public_key: vapid_public_key,
            payload: payload
          )
        rescue WebPush::ExpiredSubscription, WebPush::InvalidSubscription
          # Browser revoked the subscription — drop it so we stop trying.
          PushSubscription.delete_endpoint(endpoint)
        end

        # `vapid_public_key` is the key the subscription was made for
        def send_message(endpoint:, p256dh_key:, auth_key:, vapid_public_key:, payload:)
          WebPush.payload_send(
            message: payload,
            endpoint: endpoint,
            p256dh: p256dh_key,
            auth: auth_key,
            vapid: { subject: APP_CONFIG.vapid_subject, **key_pair_for(vapid_public_key) }
          )
        end

        def configured?
          APP_CONFIG.feature_enabled?(:push)
        end

        private

        # A subscription from before the key was stored has none, so it's from
        # before the current pair as well
        def key_pair_for(vapid_public_key)
          if vapid_public_key != APP_CONFIG.vapid_public_key && APP_CONFIG.feature_enabled?(:previous_push_keys)
            {
              public_key: APP_CONFIG.previous_vapid_public_key,
              private_key: APP_CONFIG.previous_vapid_private_key
            }
          else
            {
              public_key: APP_CONFIG.vapid_public_key,
              private_key: APP_CONFIG.vapid_private_key
            }
          end
        end
      end

      class DeliveryJob < Jobs::Base
        # A job from before the key was stored doesn't have it
        def call(endpoint:, p256dh_key:, auth_key:, payload:, vapid_public_key: nil)
          Notifications::Channels::Push.deliver_now(
            endpoint: endpoint,
            p256dh_key: p256dh_key,
            auth_key: auth_key,
            vapid_public_key: vapid_public_key,
            payload: payload
          )
        end
      end
    end
  end
end
