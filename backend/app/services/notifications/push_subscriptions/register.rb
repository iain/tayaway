# frozen_string_literal: true

module Notifications
  module PushSubscriptions
    # Stores or refreshes a browser push-subscription credential for the
    # signed-in user. The `endpoint` URL the browser hands back is the
    # natural unique key (one subscription per service worker), so the
    # underlying upsert refreshes the row when the same browser re-
    # subscribes — same endpoint, possibly new keys. `replaces` lists the
    # endpoints the browser had before, which stopped working.
    module Register
      class << self
        def call(user_id:, endpoint:, p256dh_key:, auth_key:, user_agent: nil, replaces: nil)
          Success()
            .bind { validate(endpoint) }
            .bind { store(user_id, endpoint, p256dh_key, auth_key, user_agent) }
            .bind { |stored| remove_replaced(user_id, Array(replaces).map(&:to_s) - [endpoint.to_s], stored) }
        end

        private

        def validate(endpoint)
          if endpoint.to_s.empty?
            Failure(ServiceError.validation("endpoint is required"))
          elsif PushServices.endpoint?(endpoint.to_s)
            Success()
          else
            Failure(ServiceError.validation("This browser's push service isn't supported."))
          end
        end

        def store(user_id, endpoint, p256dh_key, auth_key, user_agent)
          PushSubscription.upsert(
            user_id: user_id,
            endpoint: endpoint.to_s,
            p256dh_key: p256dh_key.to_s,
            auth_key: auth_key.to_s,
            vapid_public_key: APP_CONFIG.vapid_public_key,
            user_agent: user_agent
          )
          Success({ ok: true, vapidPublicKey: APP_CONFIG.vapid_public_key.to_s })
        end

        def remove_replaced(user_id, endpoints, stored)
          PushSubscription.delete_by_endpoint(user_id: user_id, endpoint: endpoints)
          Success(stored)
        end
      end
    end
  end
end
