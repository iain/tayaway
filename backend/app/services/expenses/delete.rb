# frozen_string_literal: true

module Expenses
  # Service to delete an expense, by any member of its workspace. Its revert
  # goes along, as that has nothing left to offset.
  module Delete
    class << self
      def call(expense_id:, membership:, workspace_id:)
        # Mutated inside the chain once the expense is loaded so the audit
        # row carries who the action was about, not just who did it.
        audit_context = {}

        Auditable.around(
          service: "Expenses::Delete",
          actor: membership,
          subject_type: "expense",
          subject_id: expense_id,
          workspace_id: workspace_id,
          context: audit_context
        ) do
          DB.transaction do
            Success()
              .bind { Expense.find_result(expense_id) }
              # Before the expense, as a settlement does: the other way
              # around they could wait for each other
              .bind { |expense| Event.lock_result(expense.event_id) }
              .bind { Expense.lock_result(expense_id) }
              .bind { |expense| Auditable.record_subject_user_id(audit_context, expense) }
              .bind { |expense| ExpensePolicy.enforce(:delete, expense, membership: membership, reverted: Expense.reverted_ids([expense_id]).any?) }
              .bind { |expense| delete_expense(expense, audit_context) }
          end
        end
      end

      private

      def delete_expense(expense, audit_context)
        revert_id = DB[:expenses].where(reverts_expense_id: expense.id).get(:id)
        if revert_id
          audit_context[:revert_expense_id] = revert_id.to_s
        end
        ids = [expense.id, revert_id].compact
        DB[:expenses].where(id: ids).delete

        Success({ deleted: ids.map { |id| { objectType: "expense", id: id.to_s } } })
      end
    end
  end
end
