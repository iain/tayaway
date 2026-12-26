# frozen_string_literal: true

module ChoreRosters
  # The attendance of the person who gets a chore, named by one of:
  #   attendance_id
  #   user_id:  a workspace member, who gets a pending attendance if they
  #             haven't answered yet
  #   guest_id: a guest at the event
  # A client names the person while their attendance is still queued there, as
  # the one the server keeps can have another id.
  module FindHolder
    class << self
      # The id given, as { name: id }, or an empty Hash
      def given(attendance_id:, user_id:, guest_id:)
        ids = { attendance_id: attendance_id, user_id: user_id, guest_id: guest_id }
        given = ids.reject { |_name, id| id.to_s.empty? }
        if given.size > 1
          Failure(ServiceError.validation("attendance_id, user_id and guest_id are mutually exclusive"))
        else
          Success(given)
        end
      end

      def call(event:, holder:, created_by_user_id:)
        if holder[:attendance_id]
          at_event(Attendance.find_result(holder[:attendance_id]), event)
        elsif holder[:guest_id]
          at_event(Success(Attendance.find_by_event_and_guest(event.id, holder[:guest_id])), event)
        else
          Attendances::EnsureMemberRow.call(event: event, user_id: holder[:user_id], created_by_user_id: created_by_user_id)
        end
      end

      private

      def at_event(found, event)
        found.bind do |attendance|
          if attendance && attendance.event_id.to_s == event.id.to_s
            Success(attendance)
          else
            Failure(ServiceError.not_found("Attendance not found on this event"))
          end
        end
      end
    end
  end
end
