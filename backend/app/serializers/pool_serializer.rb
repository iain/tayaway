# frozen_string_literal: true

# Collects and serializes objects for pool-based API responses.
#
# Objects are deduplicated by type and id. Per-type serialization logic lives
# in app/serializers/<type>_serializer.rb — this class is just the coordinator.
# With a membership, each object also gets that member's permissions.
#
# @example
#   pool = PoolSerializer.new(membership: membership)
#   pool.add(:event, [event])
#   { objects: pool.to_a }
class PoolSerializer
  def initialize(membership: nil)
    @objects = {}
    @membership = membership
  end

  # Dispatches to the serializer registered for `key` in ObjectRegistry.
  # `items` may be a single object or an array.
  def add(key, items)
    entry = ObjectRegistry::BY_KEY[key.to_s]
    raise ArgumentError, "Unknown object key: #{key.inspect}" unless entry

    # Parents add their children, so a snapshot adds many objects twice
    missing = Array(items).reject { |item| @objects.key?(object_key(entry, item)) }
    add_batch(entry, missing)
  end

  def to_a
    @objects.values
  end

  private

  def object_key(entry, item)
    "#{entry.key}:#{item.id}"
  end

  def add_batch(entry, items)
    return if items.empty?

    serializer = entry.serializer_class
    raise ArgumentError, "No serializer_class for #{entry.key}" unless serializer

    contexts = if @membership && serializer.respond_to?(:policy_context_batch)
                 serializer.policy_context_batch(items)
               else
                 {}
               end
    hashes = serializer.serialize_batch(items, pool: self)
    unless hashes.length == items.length
      raise "#{serializer}#serialize_batch returned #{hashes.length} hashes for #{items.length} items " \
            "(contract: same length with nil for skipped entries)"
    end

    items.zip(hashes).each do |item, hash|
      next unless hash

      # The first wins when a batch holds an object twice
      @objects[object_key(entry, item)] ||= PermissionAttacher.call(
        hash,
        raw_object: item,
        membership: @membership,
        policy_context: contexts[item.id.to_s] || {}
      )
    end
  end
end
