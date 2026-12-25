# frozen_string_literal: true

module Events
  # Service to delete an event.
  #
  # @example
  #   result = Events::Delete.call(event_id: "uuid", membership: membership)
  #   result.success?  # => true
  #   result.value!    # => { message: "Event deleted successfully" }
  module Delete
    class << self
      def call(event_id:, membership:)
        Auditable.around(
          service: "Events::Delete",
          actor: membership,
          subject_type: "event",
          subject_id: event_id
        ) do
          DB.transaction do
            Success()
              .bind { Event.lock_result(event_id) }
              .bind { |event| EventPolicy.enforce(:delete, event, membership: membership, has_expenses: event_has_expenses?(event)) }
              .bind { |event| delete_event(event, membership) }
          end
        end
      end

      private

      def event_has_expenses?(event)
        DB[:expenses].where(event_id: event.id).any? || DB[:settlements].where(event_id: event.id).any?
      end

      def delete_event(event, membership)
        event_id = event.id
        workspace_id = event.workspace_id

        # Capture the recipient set before the row is gone — attendances are
        # cascade-deleted, and we'd lose the lookup target if we waited.
        attending_user_ids = Attendance.for_event(event_id)
                                       .select { |a| a.going? && !a.guest? }
                                       .map { |a| a.user_id.to_s }

        DB[:events].where(id: event_id).delete

        APP_LOGGER.info { "[Events::Delete] Event #{event_id} deleted from workspace #{workspace_id}" }
        Events::OnCanceled.call(
          event: event, actor_user_id: membership.user_id, attending_user_ids: attending_user_ids
        )
        Success({ deleted: [{ objectType: "event", id: event_id.to_s }] })
      end
    end
  end
end
