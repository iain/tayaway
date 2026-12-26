# frozen_string_literal: true

module ChoreRosters
  # Service to update a chore assignment (note, pinned, or the holder). A
  # reassign arrives as an attendance_id, a user_id or a guest_id (see
  # FindHolder); both columns are kept in step either way.
  module UpdateAssignment
    class << self
      include LengthValidation

      def call(assignment_id:, roster_id:, workspace_id:, membership:, note: nil, user_id: nil, attendance_id: nil, guest_id: nil, pinned: nil)
        Auditable.around(
          service: "ChoreRosters::UpdateAssignment",
          actor: membership,
          subject_type: "chore_assignment",
          subject_id: assignment_id
        ) do
          Success()
            .bind { validate_length(note, max: ValidationLimits::MEDIUM_TEXT, field: "Note") }
            .bind { FindHolder.given(attendance_id: attendance_id, user_id: user_id, guest_id: guest_id) }
            .bind { |holder| find_assignment(assignment_id, roster_id, membership).fmap { |assignment| [assignment, holder] } }
            .bind { |(assignment, holder)| resolve_attendance(assignment, roster_id, holder, membership) }
            .bind { |ctx| update(ctx, workspace_id, note, pinned, membership) }
        end
      end

      def validate_belongs_to_roster(assignment, roster_id)
        chore = Chore.find(assignment.chore_id)
        if chore && chore.chore_roster_id.to_s == roster_id.to_s
          Success(assignment)
        else
          Failure(ServiceError.not_found("Assignment not found"))
        end
      end

      private

      def find_assignment(assignment_id, roster_id, membership)
        Success()
          .bind { ChoreAssignment.find_result(assignment_id) }
          .bind { |assignment| validate_belongs_to_roster(assignment, roster_id) }
          .bind { |assignment| ChoreAssignmentPolicy.enforce(:edit, assignment, membership: membership) }
      end

      # Resolves the incoming holder change (if any) to an attendance row on
      # the roster's event, so `update` can write both columns together.
      def resolve_attendance(assignment, roster_id, holder, membership)
        if holder.empty?
          Success({ assignment: assignment, attendance: nil })
        else
          Success()
            .bind { find_event(roster_id) }
            .bind { |event| FindHolder.call(event: event, holder: holder, created_by_user_id: membership.user_id) }
            .bind { |attendance| not_yet_assigned(assignment, attendance) }
            .fmap { |attendance| { assignment: assignment, attendance: attendance } }
        end
      end

      def find_event(roster_id)
        Success()
          .bind { ChoreRoster.find_result(roster_id) }
          .bind { |roster| Event.find_result(roster.event_id) }
      end

      def not_yet_assigned(assignment, attendance)
        NotYetAssigned
          .check(chore_id: assignment.chore_id, date: assignment.date, attendance: attendance, except_id: assignment.id)
          .fmap { attendance }
      end

      def update(ctx, workspace_id, note, pinned, membership)
        assignment, attendance = ctx.values_at(:assignment, :attendance)
        updates = {}
        updates[:note] = note_value(note) unless note.nil?
        if attendance
          updates[:user_id] = attendance.user_id&.to_s
          updates[:attendance_id] = attendance.id.to_s
        end
        updates[:pinned] = pinned unless pinned.nil?

        if updates.empty?
          return Failure(ServiceError.validation("No changes provided"))
        end

        DB.transaction do
          DB[:chore_assignments].where(id: assignment.id).update(updates)
          Broadcaster.object_changed("chore_assignment", assignment.id)
          # If the holder changed, update parent chore too
          Broadcaster.object_changed("chore", assignment.chore_id) if attendance
        end

        pool = PoolSerializer.new(membership: membership)
        updated = ChoreAssignment.find(assignment.id)
        pool.add(:chore_assignment, [updated])
        chore = Chore.find(assignment.chore_id)
        pool.add(:chore, [chore])

        Success({ objects: pool.to_a })
      end

      # An empty note clears it
      def note_value(note)
        if note.empty?
          nil
        else
          note
        end
      end
    end
  end
end
