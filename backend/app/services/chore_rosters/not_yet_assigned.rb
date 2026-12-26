# frozen_string_literal: true

module ChoreRosters
  # A person has a chore once a day. Someone else can have given it to them
  # while a change waited on a client, so this is refused rather than left to
  # the unique indexes, whose error a client takes for a temporary one.
  module NotYetAssigned
    class << self
      # `except_id`: the assignment being changed
      def check(chore_id:, date:, attendance:, except_id: nil)
        same_day = DB[:chore_assignments].where(chore_id: chore_id, date: date).exclude(id: except_id)
        holder = { attendance_id: attendance.id }
        # Rows from before attendances have only the user, and guests have none
        holder[:user_id] = attendance.user_id if attendance.user_id

        if same_day.where(Sequel.or(holder)).empty?
          Success()
        else
          name = attendance.attendee.display_name || "This person"
          Failure(ServiceError.conflict("#{name} already has this chore that day"))
        end
      end
    end
  end
end
