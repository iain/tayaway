# frozen_string_literal: true

module Expenses
  # The people sharing an expense, checked the same way whether it is created
  # or changed.
  module Participants
    FACTOR_MIN = 0.5
    FACTOR_MAX = 9.5
    FACTOR_STEP = 0.5
    FACTOR_ERROR = "Participant factor must be a multiple of 0.5 between 0.5 and 9.5"

    class << self
      # @param participants [Array<Hash>, nil] each with a user_id, and optionally an id and a factor
      # @param participant_ids [Array<String>, nil] user ids, from before participants had factors
      # @param current [Array<ExpenseParticipant>] those the expense has, who may have left the workspace since
      # @param seen [Array<Hash>, nil] those the user saw when they chose `participants`. Only what
      #   differs is changed then, so what someone else changed meanwhile stays (SYNC-G-503).
      # @return [Success(Array<Hash>)] each with :id, :user_id and :factor; without an id or a
      #   factor given, those are nil
      def validate(participants, participant_ids, workspace_id:, current: [], seen: nil)
        Success()
          .bind { read(participants, participant_ids) }
          .bind { |wanted| merge(wanted, seen, current) }
          .bind { |wanted| validate_count(wanted) }
          .bind { |wanted| validate_people(wanted, workspace_id, current) }
          .bind { |wanted| validate_factors(wanted) }
          .bind { |wanted| validate_ids(wanted, current) }
      end

      # @param participant [Hash] as `validate` returns them
      def insert(expense_id, participant)
        now = Time.now
        DB[:expense_participants].insert(
          id: participant[:id] || SecureRandom.uuid,
          expense_id: expense_id,
          user_id: participant[:user_id],
          factor: participant[:factor] || 1.0,
          created_at: now,
          updated_at: now
        )
      end

      private

      def read(participants, participant_ids)
        given = participants || participant_ids || []

        if participants.nil?
          Success(given.map { |user_id| { id: nil, user_id: user_id.to_s.downcase, factor: nil } })
        elsif given.all?(Hash)
          Success(given.map { |participant| read_participant(participant.transform_keys(&:to_sym)) })
        else
          Failure(ServiceError.validation("Each participant must be an object with user_id"))
        end
      end

      def merge(wanted, seen, current)
        if seen.nil?
          Success(wanted)
        else
          read(seen, nil).fmap { |seen_people| apply_changes(wanted, seen_people, current) }
        end
      end

      # No participants means that everyone shares. There is no one to add to
      # or remove from then, and removing the last one mustn't lead to it, so
      # the user's list is taken as it is.
      def apply_changes(wanted, seen, current)
        merged = merged_people(wanted, seen, current)
        if [wanted, seen, current, merged].all?(&:any?)
          merged
        else
          wanted
        end
      end

      def merged_people(wanted, seen, current)
        rows = current.map { |row| { id: row.id.to_s, user_id: row.user_id.to_s, factor: row.factor } }
        before, after, now = [seen, wanted, rows].map { |people| people.to_h { |person| [person[:user_id], person] } }

        added = after.except(*before.keys)
        reweighted = after.slice(*(before.keys & now.keys))
                          .reject { |user_id, person| person[:factor] == before[user_id][:factor] }
        now.merge(added, reweighted).except(*(before.keys - after.keys)).values
      end

      def read_participant(participant)
        {
          id: participant[:id]&.to_s&.downcase,
          user_id: participant[:user_id].to_s.downcase,
          factor: read_factor(participant[:factor] || 1.0)
        }
      end

      # What isn't a number becomes 0, which is no valid factor
      def read_factor(factor)
        Float(factor, exception: false) || 0.0
      end

      def validate_count(wanted)
        if wanted.length > ValidationLimits::PARTICIPANT_MAX
          Failure(ServiceError.validation("Too many participants (maximum #{ValidationLimits::PARTICIPANT_MAX})"))
        else
          Success(wanted)
        end
      end

      def validate_people(wanted, workspace_id, current)
        user_ids = wanted.map { |participant| participant[:user_id] }

        if user_ids.any?(&:empty?)
          Failure(ServiceError.validation("Each participant must have a user_id"))
        elsif user_ids.uniq.length != user_ids.length
          Failure(ServiceError.validation("Participants must be unique"))
        elsif all_allowed?(user_ids - current.map { |participant| participant.user_id.to_s }, workspace_id)
          Success(wanted)
        else
          Failure(ServiceError.validation("One or more participant user IDs are invalid"))
        end
      end

      def all_allowed?(user_ids, workspace_id)
        user_ids.all? { |user_id| UUID::REGEX.match?(user_id) } &&
          DB[:workspace_memberships].where(workspace_id: workspace_id, user_id: user_ids).count == user_ids.length
      end

      def validate_factors(wanted)
        if wanted.filter_map { |participant| participant[:factor] }.all? { |factor| valid_factor?(factor) }
          Success(wanted)
        else
          Failure(ServiceError.validation(FACTOR_ERROR))
        end
      end

      def valid_factor?(factor)
        factor.between?(FACTOR_MIN, FACTOR_MAX) && (factor % FACTOR_STEP).zero?
      end

      # An id is new, or that of the row the person already has
      def validate_ids(wanted, current)
        ids = wanted.filter_map { |participant| participant[:id] }
        kept = current.map { |participant| [participant.id.to_s, participant.user_id.to_s] }
        added = wanted.reject { |participant| kept.include?([participant[:id], participant[:user_id]]) }

        if ids.uniq.length == ids.length
          added.reduce(Success(wanted)) do |result, participant|
            result.bind { ClientId.unused(ExpenseParticipant, participant[:id], field: "Participant id").fmap { wanted } }
          end
        else
          Failure(ServiceError.validation("Participant ids must be unique"))
        end
      end
    end
  end
end
