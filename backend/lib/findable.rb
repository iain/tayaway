# frozen_string_literal: true

# Mixin providing a standard find_result class method: not found, or gone
# when the change log still records the object's deletion (30 days, see
# Sync::CompactChangeLog). Include this module inside `class << self`.
#
# The including class must define a `find(id)` class method.
#
# The object_type string used for the change-log lookup and the
# human-readable label used in error messages are both derived from
# the class name (e.g. SettlementTransfer → "settlement_transfer" /
# "Settlement transfer").
#
# @example
#   class Event
#     class << self
#       include Findable
#     end
#   end
module Findable
  def find_result(id)
    item = find(id)
    if item
      Success(item)
    elsif DB[:sync_changes].where(object_type: deleted_item_object_type, object_id: id, op: "delete").any?
      Failure(ServiceError.gone("#{deleted_item_label} not found"))
    else
      Failure(ServiceError.not_found("#{deleted_item_label} not found"))
    end
  end

  private

  # The class name's words, lower case: SettlementTransfer → settlement, transfer
  def name_words
    # evilution:equivalent: each word starts with a capital, so downcase! always changes it
    name.split(/(?=[A-Z])/).map(&:downcase)
  end

  def deleted_item_object_type
    name_words.join("_")
  end

  def deleted_item_label
    # evilution:equivalent: the first word starts lower case here, so capitalize! always changes it
    name_words.join(" ").capitalize
  end
end
