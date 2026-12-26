# frozen_string_literal: true

# Base module for all policy classes. Each policy declares an ACTIONS constant
# listing its permission methods. Each method returns Success() or Failure(:reason).
#
# @example
#   class EventPolicy
#     include Policy
#     ACTIONS = %i[edit delete].freeze
#
#     def edit
#       if @owner then Success() else Failure(:not_owner) end
#     end
#   end
#
#   EventPolicy.new(event, membership: m).permissions
#   # => { edit: { allowed: true }, delete: { allowed: false, reason: "not_owner" } }
module Policy
  # What a refusal tells the user, per reason (SYNC-G-601): a queued change
  # can be refused long after the user made it, so the sentence has to make
  # sense on its own
  REFUSALS = {
    not_owner: "Only whoever created this, or a workspace admin, can do that.",
    not_creator: "Only whoever created this can do that.",
    not_event_owner: "Only whoever created the event, or a workspace admin, can do that.",
    not_creator_or_event_owner: "Only whoever created this or the event, or a workspace admin, can do that.",
    not_admin_or_owner: "Only a workspace admin or the owner can do that.",
    not_workspace_owner: "Only the workspace owner can do that.",
    not_sender: "Only whoever sends this transfer can do that.",
    not_pair_member: "Only the sender or the recipient of a transfer can mark it as paid.",
    not_revert_authority: "Only whoever paid or filed the expense, the event's creator or a workspace admin can revert it.",
    cannot_change_own_role: "You can't change your own role.",
    cannot_change_owner: "The workspace owner's role can't be changed.",
    has_expenses: "There are expenses or settlements for this event. Settle up and delete those expenses first.",
    has_going_guests: "You have guests going on this event. Remove your guests first, then decline.",
    has_attendances: "This guest is on the list for one or more events, so their history stays. Rename them instead.",
    settled: "This expense is locked into a settlement. Use Revert to offset it on the next settlement.",
    not_settled: "Only an expense that is part of a settlement can be reverted.",
    is_revert: "This is a revert entry. To change your mind, file a fresh expense instead.",
    settled_and_reverted: "This expense is locked into a settlement, and a revert already offsets it. File a fresh expense instead.",
    reverted: "This expense has been reverted, so it can't be changed anymore. Delete it, which also deletes the revert, or file a fresh expense.",
    revert_of_revert: "A revert can't be reverted. File a fresh expense instead.",
    superseded: "This transfer was rolled into a follow-up settlement.",
    locked_in_followup: "A follow-up settlement treats this transfer as paid. Delete the follow-up first if you really need to undo it.",
    not_tip: "Only the most recent settlement can be deleted.",
    already_paid: "This transfer is already marked as paid.",
    already_resolved: "The date poll is already closed.",
    no_date_ranges: "The date poll has no dates to choose from yet."
  }.freeze

  class << self
    def included(base)
      base.extend(ClassMethods)
    end

    def refusal(reason)
      REFUSALS.fetch(reason)
    end

    def refused(reason)
      ServiceError.forbidden(refusal(reason), reason: reason.to_s)
    end
  end

  module ClassMethods
    def enforce(action, subject, **kwargs)
      unless self::ACTIONS.include?(action)
        raise ArgumentError, "Unknown action #{action.inspect} for #{name}"
      end

      new(subject, **kwargs)
        .public_send(action)
        .bind { Success(subject) }
        .or { |reason| Failure(Policy.refused(reason)) }
    end
  end

  def permissions
    self.class::ACTIONS.each_with_object({}) do |action, hash|
      hash[action] = to_permission(send(action))
    end
  end

  private

  def to_permission(result)
    case result
    in Success
      { allowed: true }
    in Failure(reason)
      { allowed: false, reason: reason.to_s }
    end
  end
end
