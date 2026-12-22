# frozen_string_literal: true

module Sync
  # How scopes are named: "workspace:<uuid>" and "user:<id>", the strings the
  # change log, the cursors and the clients all use. The one place that
  # builds or reads one, apart from the SQL in migration 057.
  module Scope
    # Any other id would fail the uuid cast; lowercase, as the log names scopes
    WORKSPACE = /\Aworkspace:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\z/
    USER_PREFIX = "user:"

    class << self
      def workspace(workspace_id)
        "workspace:#{workspace_id}"
      end

      def user(user_id)
        "#{USER_PREFIX}#{user_id}"
      end

      # nil unless the scope is a workspace's, written as the log names it
      def workspace_id(scope)
        scope[WORKSPACE, 1]
      end

      def user_id(scope)
        scope.delete_prefix(USER_PREFIX)
      end

      # "workspace" or "user"
      def kind(scope)
        scope.split(":").first
      end
    end
  end
end
