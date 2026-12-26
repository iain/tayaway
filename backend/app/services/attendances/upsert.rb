# frozen_string_literal: true

# Required here rather than autoloaded, so mutation testing can evaluate
# this file before the app has loaded
require_relative "../length_validation"

module Attendances
  # Create or update an attendance — the single write path for member and
  # guest rows alike (doc/attendances.md). RSVP is the action of calling
  # this; attendance is the stored answer.
  #
  # `membership` is the actor. The subject is exactly one of:
  #   user_id:  a workspace member
  #   guest_id: an existing workspace guest
  #   guest:    an inline `{ id:, name: }` payload — creates the guest in the
  #             same transaction when the (client-generated) id is new, so a
  #             new-guest-plus-attendance flow is one idempotent command.
  #
  # `keep_days` says the actor didn't change the days: someone who is going
  # keeps the days they have, and `days` counts for anyone else.
  #
  # Rows conflict on the partial unique indexes (one row per person per
  # event): re-upserting keeps the existing row's id and original filer, and
  # re-adding a removed guest flips their declined row back to going.
  module Upsert
    # evilution:equivalent: nothing mutates it
    STATUSES = %w[pending going declined].freeze

    class << self
      # evilution:equivalent: re-evaluating the file in place keeps the first include
      include ::LengthValidation

      def call(event_id:, membership:, attendance_id:, status:, user_id:, guest_id:, guest:, days:, host_user_id:, keep_days: false)
        resolved_id = if given?(attendance_id)
                        attendance_id
                      else
                        SecureRandom.uuid
                      end

        Auditable.around(
          service: "Attendances::Upsert",
          actor: membership,
          subject_type: "attendance",
          subject_id: resolved_id,
          context: { status: status, subject_user_id: user_id, subject_guest_id: guest_id || (guest && guest["id"]) }
        ) do
          # One transaction, holding the event's row lock from the checks to
          # the write: the host and guest checks below read each other's
          # rows, so concurrent upserts must not interleave (SYNC-G-506)
          # evilution:equivalent: within one connection; the race spec kills it, but skips mutation runs
          DB.transaction do
            checked_upsert(event_id, membership, resolved_id, status, user_id, guest_id, guest, days, host_user_id, keep_days)
          end
        end
      end

      # evilution:equivalent: nothing outside calls these
      private

      def checked_upsert(event_id, membership, resolved_id, status, user_id, guest_id, guest, days, host_user_id, keep_days)
        # evilution:equivalent: a chain starts from Success() by convention
        Success()
          .bind { validate_status(status) }
          .bind { validate_subject_params(user_id, guest_id, guest) }
          .bind { Event.lock_result(event_id) }
          .bind { |event| EventPolicy.enforce(:create_attendance, event, membership: membership) }
          .bind { |event| validate_event_has_dates(event) }
          .bind { |event| resolve_subject(event, user_id, guest_id, guest) }
          .bind { |ctx| resolve_host(ctx, host_user_id, membership) }
          .bind { |ctx| validate_host_attending(ctx, status) }
          .bind { |ctx| validate_member_decline(ctx, status) }
          .bind { |ctx| resolve_days(ctx, status, days, keep_days) }
          .bind { |ctx| upsert_attendance(ctx, status, resolved_id, membership.user_id) }
      end

      def validate_status(status)
        if STATUSES.include?(status)
          Success()
        elsif given?(status)
          Failure(ServiceError.validation("status must be one of pending, going, declined"))
        else
          Failure(ServiceError.validation("status is required"))
        end
      end

      def validate_subject_params(user_id, guest_id, guest)
        member = given?(user_id)
        existing_guest = given?(guest_id)
        inline_guest = !guest.nil?

        # evilution:equivalent: & agrees with && on booleans
        if existing_guest && inline_guest
          Failure(ServiceError.validation("guest_id and guest are mutually exclusive"))
        # evilution:equivalent: & and | agree with && and || on booleans; specs cover each subject pair
        elsif member && (existing_guest || inline_guest)
          Failure(ServiceError.validation("Attendance subject must be either a member or a guest, not both"))
        # evilution:equivalent: | agrees with || on booleans
        elsif member || existing_guest || inline_guest
          Success()
        else
          Failure(ServiceError.validation("user_id or guest is required"))
        end
      end

      def given?(value)
        !value.to_s.empty?
      end

      def validate_event_has_dates(event)
        if event.start_date && event.end_date
          Success(event)
        else
          Failure(ServiceError.validation("Event does not have dates set"))
        end
      end

      # Resolves the subject into `{ event:, subject: }` where subject is
      # `{ kind: :member, user_id: }` or `{ kind: :guest, guest_id:, create: }`
      # (`create` carries the name when the inline guest doesn't exist yet).
      def resolve_subject(event, user_id, guest_id, guest)
        if given?(user_id)
          Subjects.validate(event: event, user_id: user_id)
                  .bind { Success({ event: event, subject: { kind: :member, user_id: user_id } }) }
        elsif guest
          resolve_inline_guest(event, guest)
        else
          Guest.find_result(guest_id)
               .bind { |g| validate_guest_workspace(event, g) }
               .bind { |g| Success({ event: event, subject: { kind: :guest, guest_id: g.id.to_s } }) }
        end
      end

      def resolve_inline_guest(event, guest)
        payload_id = guest["id"]
        resolved_guest_id = if given?(payload_id)
                              payload_id
                            else
                              SecureRandom.uuid
                            end
        existing = Guest.find(resolved_guest_id)

        if existing
          # Replay or race of an already-created guest: keep the stored name —
          # renames go through Guests::Rename, never through an upsert replay.
          # evilution:equivalent: swapping the arguments compares the same two workspace ids
          validate_guest_workspace(event, existing)
            .bind { Success({ event: event, subject: { kind: :guest, guest_id: existing.id.to_s } }) }
        else
          name = guest["name"]&.strip
          validate_length(name, max: ValidationLimits::SHORT_STRING, field: "Name", required: true)
            .bind { Success({ event: event, subject: { kind: :guest, guest_id: resolved_guest_id, create: { name: name } } }) }
        end
      end

      # evilution:equivalent: swapping the arguments compares the same two workspace ids
      def validate_guest_workspace(event, guest)
        if guest.workspace_id == event.workspace_id
          Success(guest)
        else
          Failure(ServiceError.validation("Guest is not part of this workspace"))
        end
      end

      # Guest rows are billed to a hosting member: an explicit host must be a
      # workspace member; otherwise the guest keeps the host they have, and
      # a guest new to the event gets the actor. Only an explicit host may
      # reassign hostship on an existing row: an implicit default must never
      # steal the guest from their current host.
      def resolve_host(ctx, host_user_id, membership)
        if ctx.fetch(:subject).fetch(:kind) != :guest
          Success(ctx)
        elsif !given?(host_user_id)
          Success({ **ctx, host: current_host(ctx) || membership.user_id })
        elsif WorkspaceMembership.find_by_workspace_and_user(ctx.fetch(:event).workspace_id, host_user_id)
          # evilution:equivalent: the flag is only ever stored as true, so testing for the key is the same
          Success({ **ctx, host: host_user_id, host_explicit: true })
        else
          Failure(ServiceError.validation("Host is not a member of this workspace"))
        end
      end

      def current_host(ctx)
        DB[:attendances].where(event_id: ctx.fetch(:event).id, guest_id: ctx.fetch(:subject).fetch(:guest_id)).get(:host_user_id)
      end

      # The decline guard below refuses to strand going guests on an absent
      # host; this is the same invariant from the other direction — a guest
      # cannot be marked going under a host who has already declined. Pending
      # (or unanswered) hosts don't block: undecided is not absent, and a date
      # reset parks everyone at pending. Nor do non-going guest transitions —
      # parking or removing a guest must always work.
      def validate_host_attending(ctx, status)
        # evilution:equivalent: symbols are unique, and & agrees with && on booleans
        if ctx.fetch(:subject).fetch(:kind) == :guest && status == "going" &&
           !DB[:attendances].where(event_id: ctx.fetch(:event).id, user_id: ctx.fetch(:host), status: "declined").empty?
          Failure(ServiceError.forbidden("The host is marked as not attending this event"))
        else
          Success(ctx)
        end
      end

      def validate_member_decline(ctx, status)
        subject = ctx.fetch(:subject)
        event_id = ctx.fetch(:event).id
        # evilution:equivalent: a guest has no expenses, and hosts no guests
        if subject.fetch(:kind) == :member && status == "declined"
          if !DB[:expenses].where(event_id: event_id, user_id: subject.fetch(:user_id)).empty?
            Failure(ServiceError.forbidden("You cannot decline while you have expenses on this event"))
          elsif !DB[:attendances].where(event_id: event_id, host_user_id: subject.fetch(:user_id), status: "going").empty?
            # Their guests would keep billing a host who isn't coming. Pending
            # guests don't block — they aren't counted anywhere.
            Failure(ServiceError.forbidden("You cannot decline while you have guests going on this event"))
          else
            Success(ctx)
          end
        else
          Success(ctx)
        end
      end

      # Days carry meaning only when going; otherwise they are stored NULL.
      # A full-coverage or empty day set normalizes to NULL ("whole event").
      def resolve_days(ctx, status, days, keep_days)
        current = current_row(ctx) if keep_days
        if status == "going" && current&.going?
          Success({ **ctx, days: current.days })
        elsif status == "going"
          case days
          in nil then Success({ **ctx, days: nil })
          in Array then parse_days(ctx, days)
          else Failure(ServiceError.validation("days must be a list of dates"))
          end
        else
          Success({ **ctx, days: nil })
        end
      end

      def current_row(ctx)
        subject = ctx.fetch(:subject)
        event_id = ctx.fetch(:event).id
        if subject.fetch(:kind) == :member
          Attendance.find_by_event_and_user(event_id, subject.fetch(:user_id))
        else
          Attendance.find_by_event_and_guest(event_id, subject.fetch(:guest_id))
        end
      end

      def parse_days(ctx, days)
        event = ctx.fetch(:event)
        begin
          # evilution:equivalent: nothing reads days or the unsorted list again
          parsed = days.map { |day| Date.iso8601(day) }.uniq.sort
        # evilution:equivalent: nothing else in the block raises
        rescue Date::Error, TypeError
          return Failure(ServiceError.validation("Invalid date format"))
        end

        if [[], (event.start_date..event.end_date).to_a].include?(parsed)
          Success({ **ctx, days: nil })
        elsif !(event.start_date..event.end_date).cover?(parsed.first..parsed.last)
          Failure(ServiceError.validation("Days must fall within the event date range"))
        else
          Success({ **ctx, days: parsed })
        end
      end

      def upsert_attendance(ctx, status, attendance_id, actor_user_id)
        subject = ctx.fetch(:subject)
        # evilution:equivalent: a Date's JSON is its ISO 8601 string
        days_json = ctx.fetch(:days) && Sequel.pg_jsonb(ctx.fetch(:days).map(&:iso8601))
        now = Time.now
        created_guest = create_inline_guest(ctx, actor_user_id, now)
        # evilution:equivalent: symbols are unique
        row = if subject.fetch(:kind) == :member
                upsert_member_row(ctx, status, days_json, attendance_id, actor_user_id, now)
              else
                upsert_guest_row(ctx, status, days_json, attendance_id, actor_user_id, now)
              end
        Broadcaster.object_changed("attendance", row.fetch(:id))

        Success({ attendance_id: row.fetch(:id), created: row.fetch(:created), guest_id: subject[:guest_id],
                  guest_created: !created_guest.nil? }
        )
      end

      # Returns the inserted guest row, or nil when nothing was created
      # (member subject, existing guest, or an idempotent replay).
      def create_inline_guest(ctx, actor_user_id, now)
        subject = ctx.fetch(:subject)
        # evilution:equivalent: the key is there only with a value
        if subject[:create]
          # DO NOTHING on id conflict: a replay must not resurrect a name the
          # guest has since been renamed to.
          # evilution:equivalent: one row, and any conflict is on the id
          created = DB[:guests].returning(:id).insert_conflict(target: :id)
                               .insert(id: subject.fetch(:guest_id), workspace_id: ctx.fetch(:event).workspace_id,
                                       name: subject[:create].fetch(:name), created_by_user_id: actor_user_id,
                                       created_at: now
                               )
                               .first
          # An existing guest takes the other branch, so only a concurrent
          # create finds the id taken here, which no test can interleave
          Broadcaster.object_changed("guest", subject.fetch(:guest_id)) if created # evilution:equivalent: see above
          created
        end
      end

      # `created_by_user_id` is intentionally absent from both conflict
      # updates so the original filer sticks even if a different actor later
      # edits.
      def upsert_member_row(ctx, status, days_json, attendance_id, actor_user_id, now)
        insert_row(attendance_id, ctx, status, days_json, actor_user_id, now,
                   target: :user_id, row: { user_id: ctx.fetch(:subject).fetch(:user_id) }
        )
      end

      def upsert_guest_row(ctx, status, days_json, attendance_id, actor_user_id, now)
        insert_row(attendance_id, ctx, status, days_json, actor_user_id, now,
                   target: :guest_id, row: { guest_id: ctx.fetch(:subject).fetch(:guest_id), host_user_id: ctx.fetch(:host) }
        )
      end

      # Rows conflict on one of the partial unique indexes, on event and
      # either user or guest. Broadcaster.object_changed sets updated_at.
      def insert_row(attendance_id, ctx, status, days_json, actor_user_id, now, target:, row:)
        update = { status: Sequel[:excluded][:status], days: Sequel[:excluded][:days] }
        # Only an explicit host may take over an existing guest row
        # evilution:equivalent: the flag is only ever stored as true
        update[:host_user_id] = Sequel[:excluded][:host_user_id] if ctx[:host_explicit]

        # evilution:equivalent: one row, and the columns come back by name
        DB[:attendances].returning(:id, Sequel.lit("(xmax = 0) AS created"))
                        .insert_conflict(target: [:event_id, target], conflict_where: Sequel.~(target => nil), update: update)
                        .insert(id: attendance_id, event_id: ctx.fetch(:event).id, status: status, days: days_json,
                                created_by_user_id: actor_user_id, created_at: now, **row
                        )
                        .first
      end
    end
  end
end
