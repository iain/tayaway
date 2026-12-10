# frozen_string_literal: true

# Attaches policy-computed permissions to a serialized object hash.
#
# This is the single code path for permission merging — used both at sync time
# (PoolSerializer) and at broadcast time (Websocket::ConnectionManager), so the
# two can never drift.
#
# @example
#   PermissionAttacher.call(
#     event_hash,
#     raw_object: event,
#     membership: membership,
#     policy_context: { has_expenses: true }
#   )
#   # => event_hash.merge(permissions: { edit: { allowed: true }, ... })
module PermissionAttacher
  class << self
    # Real policy bugs (NoMethodError, ArgumentError, Sequel::DatabaseError, …)
    # propagate to the caller — sync returns 500, broadcast's per-object rescue
    # in `attach_to_message` logs and skips the one bad object. The only
    # exception we rescue locally is a genuinely-expected NameError from
    # const_get when a registry entry points at a class that isn't loaded.
    def call(hash, raw_object:, membership:, policy_context: {})
      return hash unless membership

      entry = ObjectRegistry::BY_CLIENT_TYPE[hash[:objectType]]
      return hash unless entry&.policy

      policy_class = resolve_policy_class(entry.policy, hash, membership)
      return hash unless policy_class

      policy = policy_class.new(raw_object, membership: membership, **policy_context)
      hash.merge(permissions: policy.permissions)
    end

    private

    def resolve_policy_class(name, hash, membership)
      Object.const_get(name)
    rescue NameError => e
      APP_LOGGER.error do
        "[PermissionAttacher] Unknown policy class #{name.inspect} for " \
          "#{hash[:objectType]} id=#{hash[:id]} membership=#{membership.id}: #{e.message}"
      end
      nil
    end
  end
end
