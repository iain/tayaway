# frozen_string_literal: true

module ChoreRosters
  # Service to pin an assignment (always pinned=true). The assignee arrives
  # as an attendance_id, a user_id or a guest_id (see FindHolder).
  module CreateAssignment
    class << self
      include LengthValidation

      def call(roster_id:, workspace_id:, membership:, chore_id:, date:, user_id: nil, attendance_id: nil, guest_id: nil, note: nil, id: nil)
        new_id = id || SecureRandom.uuid

        Auditable.around(
          service: "ChoreRosters::CreateAssignment",
          actor: membership,
          subject_type: "chore_assignment",
          subject_id: new_id
        ) do
          Success()
            .bind { FindHolder.given(attendance_id: attendance_id, user_id: user_id, guest_id: guest_id) }
            .bind { |holder| validate(chore_id, holder, date) }
            .bind { |valid| validate_length(note, max: ValidationLimits::MEDIUM_TEXT, field: "Note").fmap { valid } }
            .bind { |valid| enforce_policy(roster_id, membership, valid) }
            .bind { |valid| validate_chore_belongs(valid, roster_id) }
            .bind { |valid| validate_date_in_range(valid, roster_id) }
            .bind { |valid| resolve_attendance(valid, membership) }
            .bind { |valid| NotYetAssigned.check(**valid.slice(:chore_id, :date, :attendance)).fmap { valid } }
            .bind { |valid| ClientId.unused(ChoreAssignment, new_id).fmap { valid } }
            .bind { |valid| create_assignment(valid, workspace_id, note, new_id, membership) }
        end
      end

      private

      def validate(chore_id, holder, date)
        if chore_id.nil? || chore_id.empty?
          return Failure(ServiceError.validation("chore_id is required"))
        end

        if holder.empty?
          return Failure(ServiceError.validation("attendance_id, user_id or guest_id is required"))
        end

        if date.nil? || date.empty?
          return Failure(ServiceError.validation("date is required"))
        end

        Success({ chore_id: chore_id, holder: holder, date: Date.parse(date) })
      end

      def enforce_policy(roster_id, membership, valid)
        roster = ChoreRoster.find(roster_id)
        return Failure(ServiceError.not_found("Roster not found")) unless roster

        ChoreRosterPolicy.enforce(:edit, roster, membership: membership)
                         .fmap { valid }
      end

      def validate_chore_belongs(valid, roster_id)
        chore = Chore.find(valid[:chore_id])
        if chore.nil? || chore.chore_roster_id.to_s != roster_id.to_s
          return Failure(ServiceError.not_found("Chore not found in this roster"))
        end

        Success(valid)
      end

      def validate_date_in_range(valid, roster_id)
        roster = ChoreRoster.find(roster_id)
        return Failure(ServiceError.not_found("Roster not found")) unless roster

        event = Event.find(roster.event_id)
        return Failure(ServiceError.not_found("Event not found")) unless event

        if event.start_date && event.end_date
          if valid[:date] < event.start_date || valid[:date] > event.end_date
            return Failure(ServiceError.validation("Date must be within event date range"))
          end
        end

        Success(valid.merge(event: event))
      end

      def resolve_attendance(valid, membership)
        FindHolder
          .call(event: valid[:event], holder: valid[:holder], created_by_user_id: membership.user_id)
          .fmap { |attendance| valid.merge(attendance: attendance) }
      end

      def create_assignment(valid, workspace_id, note, assignment_id, membership)
        attendance = valid[:attendance]
        now = Time.now

        DB.transaction do
          DB[:chore_assignments].insert(
            id: assignment_id,
            chore_id: valid[:chore_id],
            user_id: attendance.user_id&.to_s,
            attendance_id: attendance.id.to_s,
            date: valid[:date],
            pinned: true,
            note: note,
            created_at: now,
            updated_at: now
          )
          Broadcaster.object_changed("chore_assignment", assignment_id)
          # Update parent chore so clients see new assignment_ids
          Broadcaster.object_changed("chore", valid[:chore_id])
        end

        pool = PoolSerializer.new(membership: membership)
        assignment = ChoreAssignment.find(assignment_id)
        pool.add(:chore_assignment, [assignment])
        chore = Chore.find(valid[:chore_id])
        pool.add(:chore, [chore])

        # Post-commit side effect: a failure here must not undo the
        # already-saved assignment, so it's isolated like other
        # notification work.
        Notifications::Safely.deliver(context: "ChoreRosters::CreateAssignment#reminder") do
          timezone = ScheduleReminder.timezone_for_roster(chore.chore_roster_id)
          ScheduleReminder.call(assignment: assignment, chore: chore, timezone: timezone)
        end

        Success({ objects: pool.to_a })
      end
    end
  end
end
