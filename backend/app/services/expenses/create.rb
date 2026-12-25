# frozen_string_literal: true

module Expenses
  # Service to create a new expense on an event.
  module Create
    class << self
      def call(event_id:, membership:, user_id:, workspace_id:, description:, amount:, start_date:, end_date:,
               id: nil, participant_ids: nil, participants: nil)
        Auditable.around(
          service: "Expenses::Create",
          actor: membership,
          subject_type: "expense",
          subject_id: id,
          workspace_id: workspace_id,
          context: { amount: amount, subject_user_id: user_id }
        ) do
          Success()
            .bind { Event.find_result(event_id) }
            .bind { |event| EventPolicy.enforce(:create_expense, event, membership: membership) }
            .bind { |event| ClientId.unused(Expense, id).fmap { event } }
            .bind { |event| Subjects.validate(event: event, user_id: user_id) }
            .bind { validate(description, amount, start_date, end_date) }
            .bind { |valid| validate_date_range(valid, event_id) }
            .bind { |valid| validate_rsvp(valid, event_id, user_id) }
            .bind { |valid| validate_participants(valid, participants, participant_ids, workspace_id) }
            .bind { |valid| create_expense(event_id, membership, user_id, workspace_id, valid, id) }
        end
      end

      private

      def validate(description, amount, start_date, end_date)
        if description.nil? || description.empty?
          return Failure(ServiceError.validation("Description is required"))
        end

        if description.length > ValidationLimits::SHORT_STRING
          return Failure(ServiceError.validation("Description is too long (maximum 255 characters)"))
        end

        if amount.nil? || amount <= 0
          return Failure(ServiceError.validation("Amount must be greater than zero"))
        end

        if amount > ValidationLimits::EXPENSE_AMOUNT_MAX
          return Failure(ServiceError.validation("Amount cannot exceed 1,000,000"))
        end

        if start_date.nil? || start_date.empty? || end_date.nil? || end_date.empty?
          return Failure(ServiceError.validation("Start date and end date are required"))
        end

        parsed_start, parsed_end = begin
          [Date.strptime(start_date, "%Y-%m-%d"), Date.strptime(end_date, "%Y-%m-%d")]
        rescue Date::Error
          return Failure(ServiceError.validation("Dates must be in YYYY-MM-DD format"))
        end

        if parsed_start > parsed_end
          return Failure(ServiceError.validation("Start date must be on or before end date"))
        end

        Success({ description: description, amount: amount, start_date: parsed_start, end_date: parsed_end })
      end

      def validate_date_range(valid, event_id)
        event = Event.find(event_id)
        if event&.start_date && event.end_date
          if valid[:start_date] < event.start_date || valid[:end_date] > event.end_date
            return Failure(ServiceError.validation("Expense dates must fall within event date range"))
          end
        end

        Success(valid)
      end

      def validate_rsvp(valid, event_id, subject_user_id)
        attendance = Attendance.find_by_event_and_user(event_id, subject_user_id)

        if attendance.nil? || !attendance.going?
          return Failure(ServiceError.forbidden("User must RSVP as attending before expenses can be added"))
        end

        Success(valid)
      end

      def validate_participants(valid, participants, participant_ids, workspace_id)
        Participants.validate(participants, participant_ids, workspace_id: workspace_id)
                    .fmap { |wanted| valid.merge(participants: wanted) }
      end

      def create_expense(event_id, membership, user_id, workspace_id, valid, id)
        now = Time.now
        expense_id = id || SecureRandom.uuid

        DB.transaction do
          DB[:expenses].insert(
            id: expense_id,
            event_id: event_id,
            user_id: user_id,
            created_by_user_id: membership.user_id,
            amount: valid[:amount],
            description: valid[:description],
            start_date: valid[:start_date],
            end_date: valid[:end_date],
            created_at: now,
            updated_at: now
          )
          insert_participants(expense_id, valid[:participants])
          Broadcaster.object_changed("expense", expense_id)
        end

        Expenses::OnAdded.call(
          event_id: event_id,
          actor_user_id: membership.user_id,
          description: valid[:description],
          amount: valid[:amount],
          workspace_id: workspace_id
        )

        pool = PoolSerializer.new(membership: membership)
        pool.add(:expense, [Expense.find(expense_id)])

        Success({ objects: pool.to_a })
      end

      def insert_participants(expense_id, participants)
        now = Time.now
        participants.each do |p|
          participant_id = p[:id] || SecureRandom.uuid
          DB[:expense_participants].insert(
            id: participant_id,
            expense_id: expense_id,
            user_id: p[:user_id],
            factor: p[:factor] || 1.0,
            created_at: now,
            updated_at: now
          )
          Broadcaster.object_changed("expense_participant", participant_id)
        end
      end
    end
  end
end
