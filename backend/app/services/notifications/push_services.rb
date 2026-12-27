# frozen_string_literal: true

module Notifications
  # The services browsers have their push messages delivered through. A
  # browser gets an endpoint at one of them when it subscribes, so any other
  # address isn't a push subscription.
  module PushServices
    HOSTS = %w[
      fcm.googleapis.com
      jmt17.google.com
    ].freeze
    # With a subdomain that can differ
    DOMAINS = %w[
      push.services.mozilla.com
      push.apple.com
      notify.windows.com
    ].freeze

    class << self
      def endpoint?(url)
        uri = URI.parse(url)
        if !uri.is_a?(URI::HTTPS) || uri.userinfo
          false
        elsif e2e_server?(uri.host)
          true
        else
          uri.port == uri.default_port && known?(uri.host.to_s.downcase)
        end
      rescue URI::InvalidURIError
        false
      end

      private

      def known?(host)
        HOSTS.include?(host) || DOMAINS.any? { |domain| host.end_with?(".#{domain}") }
      end

      # The e2e tests bring their own push service
      def e2e_server?(host)
        APP_CONFIG.e2e? && host == "localhost"
      end
    end
  end
end
