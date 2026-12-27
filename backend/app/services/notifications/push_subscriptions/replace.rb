# frozen_string_literal: true

module Notifications
  module PushSubscriptions
    # Puts the subscription a browser made by itself, for a new VAPID key, in
    # the place of the one it had. Only for the user who turned push on there:
    # a subscription stays in the browser when they sign out, and whoever signs
    # in next never asked for it.
    module Replace
      class << self
        def call(user_id:, replaces:, endpoint:, p256dh_key:, auth_key:, user_agent: nil)
          # Asked again after a lost answer, only the new one is there
          endpoints = [replaces.to_s, endpoint.to_s]

          Success()
            .bind { require_registered(user_id, endpoints) }
            .bind do
              DB.transaction do
                Register.call(user_id: user_id, endpoint: endpoint, p256dh_key: p256dh_key, auth_key: auth_key, user_agent: user_agent)
                        .bind { |registered| remove_replaced(user_id, replaces, endpoint, registered) }
              end
            end
        end

        private

        def require_registered(user_id, endpoints)
          if PushSubscription.registered?(user_id: user_id, endpoints: endpoints)
            Success()
          else
            Failure(ServiceError.not_found("Push isn't on for you in this browser"))
          end
        end

        def remove_replaced(user_id, replaces, endpoint, registered)
          if replaces.to_s != endpoint.to_s
            PushSubscription.delete_by_endpoint(user_id: user_id, endpoint: replaces.to_s)
          end
          Success(registered)
        end
      end
    end
  end
end
