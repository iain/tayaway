# frozen_string_literal: true

module Expenses
  # Service to update an expense, by any member of its workspace.
  module Update
    class << self
      def call(expense_id:, membership:, workspace_id:, description:, amount:,
               start_date: nil, end_date: nil,
               participant_ids: nil, participants: nil, seen_participants: nil)
        # Mutated inside the chain once the expense is loaded so the audit
        # row carries who the action was about, not just who did it.
        audit_context = { amount: amount }

        Auditable.around(
          service: "Expenses::Update",
          actor: membership,
          subject_type: "expense",
          subject_id: expense_id,
          workspace_id: workspace_id,
          context: audit_context
        ) do
          DB.transaction do
            Success()
              .bind { Expense.lock_result(expense_id) }
              .bind { |expense| Auditable.record_subject_user_id(audit_context, expense) }
              .bind { |expense| ExpensePolicy.enforce(:edit, expense, membership: membership, reverted: Expense.reverted_ids([expense_id]).any?) }
              .bind { |expense| validate_update(expense, description, amount, start_date, end_date, participants, participant_ids) }
              .bind { |valid| validate_participants(valid, participants, participant_ids, seen_participants, workspace_id) }
              .bind { |valid| update_expense(valid, membership) }
          end
        end
      end

      private

      def validate_update(expense, description, amount, start_date, end_date, participants, participant_ids)
        has_description = description && !description.empty?
        has_amount = !amount.nil?
        has_dates = (start_date && !start_date.empty?) || (end_date && !end_date.empty?)
        has_participants = !participants.nil? || !participant_ids.nil?

        if !has_description && !has_amount && !has_dates && !has_participants
          return Failure(ServiceError.validation("Description, amount, or dates are required"))
        end

        if has_description && description.length > ValidationLimits::SHORT_STRING
          return Failure(ServiceError.validation("Description is too long (maximum 255 characters)"))
        end

        if has_amount && amount <= 0
          return Failure(ServiceError.validation("Amount must be greater than zero"))
        end

        if has_amount && amount > ValidationLimits::EXPENSE_AMOUNT_MAX
          return Failure(ServiceError.validation("Amount cannot exceed 1,000,000"))
        end

        if has_dates
          sd = start_date && !start_date.empty? ? start_date : nil
          ed = end_date && !end_date.empty? ? end_date : nil
          unless sd && ed
            return Failure(ServiceError.validation("Both start date and end date are required"))
          end
          parsed_sd, parsed_ed = begin
            [Date.strptime(sd, "%Y-%m-%d"), Date.strptime(ed, "%Y-%m-%d")]
          rescue Date::Error
            return Failure(ServiceError.validation("Dates must be in YYYY-MM-DD format"))
          end

          if parsed_sd > parsed_ed
            return Failure(ServiceError.validation("Start date must be on or before end date"))
          end

          event = Event.find(expense.event_id)
          if event&.start_date && event.end_date
            if parsed_sd < event.start_date || parsed_ed > event.end_date
              return Failure(ServiceError.validation("Expense dates must fall within event date range"))
            end
          end
        end

        Success(
          expense: expense,
          description: description,
          amount: amount,
          start_date: start_date,
          end_date: end_date
        )
      end

      # Without any given, the expense keeps those it has
      def validate_participants(valid, participants, participant_ids, seen, workspace_id)
        if participants.nil? && participant_ids.nil?
          Success(valid)
        else
          current = ExpenseParticipant.for_expense(valid[:expense].id)
          Participants.validate(participants, participant_ids, workspace_id: workspace_id, current: current, seen: seen)
                      .fmap { |wanted| valid.merge(participants: wanted) }
        end
      end

      def update_expense(valid, membership)
        expense = valid[:expense]
        DB.transaction do
          updates = { updated_at: Time.now }
          updates[:description] = valid[:description] if valid[:description] && !valid[:description].empty?
          updates[:amount] = valid[:amount] unless valid[:amount].nil?
          if valid[:start_date] && !valid[:start_date].empty? && valid[:end_date] && !valid[:end_date].empty?
            updates[:start_date] = Date.strptime(valid[:start_date], "%Y-%m-%d")
            updates[:end_date] = Date.strptime(valid[:end_date], "%Y-%m-%d")
          end
          DB[:expenses].where(id: expense.id).update(updates)

          sync_participants(expense.id, valid[:participants]) if valid[:participants]

          Broadcaster.object_changed("expense", expense.id)
        end

        updated = Expense.find(expense.id)
        pool = PoolSerializer.new(membership: membership)
        pool.add(:expense, [updated])

        Success({ objects: pool.to_a })
      end

      # A person keeps their row, unless the client shows them under another
      # id: it added them while someone else did too
      def sync_participants(expense_id, participants)
        wanted_by_user = participants.to_h { |participant| [participant[:user_id], participant] }
        kept, removed = ExpenseParticipant.for_expense(expense_id).partition do |row|
          wanted = wanted_by_user[row.user_id.to_s]
          wanted && [nil, row.id.to_s].include?(wanted[:id])
        end
        DB[:expense_participants].where(id: removed.map(&:id)).delete

        kept.each { |row| change_factor(row, wanted_by_user[row.user_id.to_s][:factor]) }

        kept_user_ids = kept.map { |row| row.user_id.to_s }
        wanted_by_user.except(*kept_user_ids).each_value { |participant| Participants.insert(expense_id, participant) }
      end

      def change_factor(row, factor)
        if factor && factor != row.factor
          DB[:expense_participants].where(id: row.id).update(factor: factor, updated_at: Time.now)
        end
      end
    end
  end
end
