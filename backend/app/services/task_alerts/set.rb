# frozen_string_literal: true

module TaskAlerts
  # Sets the member's own reminder on a task ("Remind me"), or changes its
  # trigger: one per member and task. Reminders are personal, so a partner's
  # reminder on the same task is theirs and isn't touched.
  module Set
    # How far before or after the due date a reminder may be
    MAX_OFFSET_SECONDS = 28 * 86_400

    class << self
      include ::TaskLists::Validators

      def call(task_list_id:, task_item_id:, membership:, id:, trigger:)
        Auditable.around(
          service: "TaskAlerts::Set",
          actor: membership,
          subject_type: "task_item",
          subject_id: task_item_id
        ) do
          Success()
            .bind { TaskList.find_result(task_list_id) }
            .bind { |task_list| validate_in_workspace(task_list, membership) }
            .bind { |task_list| TaskItem.find_result(task_item_id).fmap { |item| [task_list, item] } }
            .bind { |(task_list, item)| validate_belongs_to_list(item, task_list) }
            .bind { |item| validate_unused_id(item, membership, id).fmap { item } }
            .bind { |item| validate_trigger(trigger).fmap { |valid| [item, valid] } }
            .bind { |(item, valid)| save(item, membership, id, valid) }
            .bind { |alert| schedule(alert, id) }
        end
      end

      private

      # Changing a reminder sends its own id; a new one brings a fresh id
      def validate_unused_id(item, membership, id)
        existing = TaskAlert.find_by_task_item_and_user(item.id, membership.user_id)
        if existing && existing.id.to_s == id
          Success()
        else
          ClientId.unused(TaskAlert, id)
        end
      end

      # Only what "Remind me" offers: an OffsetTrigger from the due date
      def validate_trigger(trigger)
        offset = SignedDuration.parse(trigger["offset"]) if trigger.is_a?(Hash)
        if offset && offset_trigger_from_due?(trigger) && offset.length_in_seconds <= MAX_OFFSET_SECONDS
          Success({ "@type" => "OffsetTrigger", "offset" => trigger["offset"], "relativeTo" => "end" })
        else
          Failure(ServiceError.validation("Remind me must be an offset from the due date, like -PT15M"))
        end
      end

      def offset_trigger_from_due?(trigger)
        trigger["@type"] == "OffsetTrigger" && trigger["relativeTo"] == "end"
      end

      # Another device may have set this member's reminder first; then that
      # one gets the new trigger and keeps its id
      def save(item, membership, id, trigger)
        rows = DB[:task_alerts]
               .insert_conflict(
                 target: %i[task_item_id user_id],
                 update: { trigger: Sequel[:excluded][:trigger] }
               )
               .returning(:id)
               .insert(
                 id: id || SecureRandom.uuid,
                 user_id: membership.user_id,
                 workspace_id: membership.workspace_id,
                 task_item_id: item.id,
                 trigger: Sequel.pg_jsonb(trigger)
               )
        TaskAlert.find_result(rows.first[:id])
      end

      def schedule(alert, id)
        Schedule.call(alert: alert)
        pool = PoolSerializer.new
        pool.add(:task_alert, alert)
        if id.nil? || alert.id.to_s == id
          Success({ objects: pool.to_a })
        else
          Success({ objects: pool.to_a, deleted: [{ objectType: "taskAlert", id: id }] })
        end
      end
    end
  end
end
