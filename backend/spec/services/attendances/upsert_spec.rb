# frozen_string_literal: true

require "spec_helper"

RSpec.describe Attendances::Upsert do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:event) { TestFactories.event(workspace: workspace, user: user) }

  def membership_for(usr)
    row = TestFactories.workspace_membership(workspace: workspace, user: usr)
    WorkspaceMembership.find(row[:id])
  end

  def set_event_dates(days = 7)
    DB[:events].where(id: event[:id]).update(start_date: Date.today, end_date: Date.today + days)
  end

  def upsert(**kwargs)
    defaults = {
      event_id: event[:id],
      membership: @membership ||= membership_for(user),
      attendance_id: SecureRandom.uuid,
      status: "going",
      user_id: nil,
      guest_id: nil,
      guest: nil,
      days: nil,
      host_user_id: nil
    }
    described_class.call(**defaults.merge(kwargs))
  end

  # A guest may only go while the host isn't declining, and the host may
  # only decline while no guest is going. Checked separately, a decline and
  # a guest's "going" could both pass; serialising per event stops that.
  it "[SYNC-G-506] holds the event's lock while it checks and writes" do
    set_event_dates
    sql = []
    logger = Object.new
    logger.define_singleton_method(:info) { |message| sql << message.to_s }
    %i[debug warn error].each { |level| logger.define_singleton_method(level) { |*| nil } }
    DB.loggers << logger

    upsert(user_id: user[:id], status: "declined")

    DB.loggers.delete(logger)
    lock = sql.index { |q| q.include?("FROM \"events\"") && q.include?("FOR UPDATE") }
    write = sql.index { |q| q =~ /INSERT INTO "attendances"|UPDATE "attendances"/ }
    expect(lock).not_to be_nil
    expect(lock).to be < write
  end

  # The checks and the write run under the event's lock, so a host's
  # decline and their guest's "going" can't both pass
  it "[SYNC-G-506] [SYNC-G-505] lets only one of a racing decline and guest RSVP through", :committed do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    set_event_dates
    guest_row = TestFactories.guest(workspace: workspace)
    TestFactories.attendance(event: event, user: user, status: "going")
    @membership = membership_for(user)
    allow(described_class).to receive(:upsert_attendance).and_wrap_original do |original, *args|
      Thread.current[:writer].pause
      original.call(*args)
    end
    results = {}
    run = lambda do |name, **args|
      lambda do |writer|
        Thread.current[:writer] = writer
        results[name] = upsert(**args)
      end
    end
    interleaving = SyncInterleaving.new(decline: run.call(:decline, user_id: user[:id], status: "declined"),
                                        guest: run.call(:guest, guest_id: guest_row[:id])
                                       )

    interleaving.advance(:decline)
    interleaving.advance(:guest)
    interleaving.finish

    expect(results.transform_values(&:success?)).to eq(decline: true, guest: false)
  end

  it "records the attempt in the audit log" do
    set_event_dates
    attendance_id = SecureRandom.uuid

    upsert(user_id: user[:id], attendance_id: attendance_id, status: "pending")
    upsert(guest: { "id" => "11111111-1111-1111-1111-111111111111", "name" => "Emma" })

    entries = DB[:audit_log_entries].order(:created_at, :id).all
    expect(entries.map { |e| e.slice(:service, :subject_type, :actor_user_id, :outcome) }.uniq)
      .to eq([{ service: "Attendances::Upsert", subject_type: "attendance", actor_user_id: user[:id], outcome: "success" }])
    expect(entries.first[:subject_id]).to eq(attendance_id)
    expect(entries.map { |e| e[:action_params].to_h }).to contain_exactly(
      { "status" => "pending", "subject_user_id" => user[:id], "subject_guest_id" => nil },
      { "status" => "going", "subject_user_id" => nil, "subject_guest_id" => "11111111-1111-1111-1111-111111111111" }
    )
  end

  it "records the answer that was changed in the audit log, whatever id the client sent" do
    set_event_dates
    attendance = TestFactories.attendance(event: event, user: user)

    upsert(user_id: user[:id], attendance_id: SecureRandom.uuid)

    expect(DB[:audit_log_entries].select_map(:subject_id)).to eq([attendance[:id]])
  end

  it "records an existing guest's id in the audit log" do
    set_event_dates
    guest_row = TestFactories.guest(workspace: workspace)

    upsert(guest_id: guest_row[:id])

    expect(DB[:audit_log_entries].get(:action_params).to_h["subject_guest_id"]).to eq(guest_row[:id])
  end

  describe "parameter validation" do
    it "requires a known status" do
      set_event_dates

      expect(upsert(user_id: user[:id], status: nil).failure.message).to eq("status is required")
      expect(upsert(user_id: user[:id], status: "").failure.message).to eq("status is required")
      expect(upsert(user_id: user[:id], status: "maybe").failure.message).to eq("status must be one of pending, going, declined")
    end

    it "requires exactly one subject" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      neither = upsert
      expect(neither.failure.message).to eq("user_id or guest is required")

      both = upsert(user_id: user[:id], guest_id: guest_row[:id])
      expect(both.failure.message).to eq("Attendance subject must be either a member or a guest, not both")

      inline = upsert(user_id: user[:id], guest: { "id" => SecureRandom.uuid, "name" => "Emma" })
      expect(inline.failure.message).to eq("Attendance subject must be either a member or a guest, not both")
    end

    it "refuses a guest given both by id and inline" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      result = upsert(guest_id: guest_row[:id], guest: { "id" => SecureRandom.uuid, "name" => "Emma" })

      expect(result.failure.message).to eq("guest_id and guest are mutually exclusive")
    end

    it "takes an empty id as no id" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      by_id = upsert(user_id: "", guest_id: guest_row[:id])
      inline = upsert(guest_id: "", guest: { "id" => SecureRandom.uuid, "name" => "Emma" })

      expect([by_id, inline].map(&:success?)).to eq([true, true])
    end

    it "returns failure when an event has only one of its dates" do
      DB[:events].where(id: event[:id]).update(start_date: Date.today)
      only_start = upsert(user_id: user[:id])
      DB[:events].where(id: event[:id]).update(start_date: nil, end_date: Date.today)
      only_end = upsert(user_id: user[:id])

      expect([only_start, only_end].map { |r| r.failure.message }.uniq).to eq(["Event does not have dates set"])
    end

    it "returns failure when the event is missing or has no dates" do
      not_found = upsert(event_id: "00000000-0000-0000-0000-000000000000", user_id: user[:id])
      expect(not_found.failure.message).to eq("Event not found")

      no_dates = upsert(user_id: user[:id])
      expect(no_dates.failure.message).to eq("Event does not have dates set")
    end

    it "returns failure when the member subject is not a workspace member" do
      set_event_dates
      stranger = TestFactories.user

      result = upsert(user_id: stranger[:id])
      expect(result.failure.message).to eq("User is not a member of this workspace")
    end
  end

  describe "member rows" do
    it "creates a going whole-event attendance under the client id" do
      set_event_dates
      client_id = SecureRandom.uuid

      result = upsert(user_id: user[:id], attendance_id: client_id)

      expect(result.value![:created]).to be true
      expect(result.value![:attendance_id].to_s).to eq(client_id)
      row = DB[:attendances].where(id: client_id).first
      expect(row[:status]).to eq("going")
      expect(row[:days]).to be_nil
      expect(row[:user_id]).to eq(user[:id])
      expect(row[:guest_id]).to be_nil
      expect(row[:host_user_id]).to be_nil
    end

    it "generates a server-side id when the client did not provide one" do
      set_event_dates

      results = [nil, ""].map do |id|
        upsert(user_id: TestFactories.user.tap { |u| membership_for(u) }[:id], attendance_id: id)
      end

      ids = results.map { |result| result.value![:attendance_id] }
      expect(ids).to all(match(UUID::REGEX))
      expect(DB[:audit_log_entries].select_map(:subject_id)).to match_array(ids)
    end

    it "stamps the row with the time of the write" do
      set_event_dates
      at = Time.at(Time.now.to_i)
      allow(Time).to receive(:now).and_return(at)

      result = upsert(user_id: user[:id])

      expect(DB[:attendances].where(id: result.value![:attendance_id]).get(:created_at)).to eq(at)
    end

    it "announces the attendance" do
      set_event_dates
      allow(Broadcaster).to receive(:object_changed).and_call_original

      result = upsert(user_id: user[:id])

      expect(Broadcaster).to have_received(:object_changed).with("attendance", result.value![:attendance_id]).once
      expect(result.value!).to include(guest_id: nil, guest_created: false)
    end

    it "stores a sorted, deduplicated day set within the event range" do
      set_event_dates
      days = [Date.today + 3, Date.today + 1, Date.today + 1].map(&:iso8601)

      result = upsert(user_id: user[:id], days: days)

      stored = DB[:attendances].where(id: result.value![:attendance_id]).get(:days).to_a
      expect(stored).to eq([Date.today + 1, Date.today + 3].map(&:iso8601))
    end

    it "takes the status as the request gives it" do
      set_event_dates

      result = upsert(user_id: user[:id], status: +"going", days: [(Date.today + 1).iso8601])

      expect(DB[:attendances].where(id: result.value![:attendance_id]).get(:days).to_a).to eq([(Date.today + 1).iso8601])
    end

    it "changes the days of an existing row" do
      set_event_dates
      first = upsert(user_id: user[:id], days: [(Date.today + 1).iso8601])

      upsert(user_id: user[:id], days: [(Date.today + 2).iso8601])

      expect(DB[:attendances].where(id: first.value![:attendance_id]).get(:days).to_a).to eq([(Date.today + 2).iso8601])
    end

    it "accepts the event's first and last days" do
      set_event_dates

      first = upsert(user_id: user[:id], days: [Date.today.iso8601])
      last = upsert(user_id: user[:id], days: [(Date.today + 7).iso8601])

      expect([first, last].map(&:success?)).to eq([true, true])
    end

    it "refuses a day just outside the event" do
      set_event_dates

      results = [Date.today - 1, Date.today + 8].map { |day| upsert(user_id: user[:id], days: [day.iso8601]) }

      expect(results.map { |r| r.failure.message }.uniq).to eq(["Days must fall within the event date range"])
    end

    it "refuses a day set that runs over either end of the event" do
      set_event_dates

      results = [[Date.today - 1, Date.today + 2], [Date.today + 1, Date.today + 8]].map do |days|
        upsert(user_id: user[:id], days: days.map(&:iso8601))
      end

      expect(results.map { |r| r.failure.message }.uniq).to eq(["Days must fall within the event date range"])
    end

    it "refuses a day that isn't a date string" do
      set_event_dates

      results = [[nil], [5]].map { |days| upsert(user_id: user[:id], days: days) }

      expect(results.map { |r| r.failure.message }.uniq).to eq(["Invalid date format"])
    end

    it "rejects malformed and out-of-range day sets" do
      set_event_dates

      invalid = upsert(user_id: user[:id], days: ["not-a-date"])
      expect(invalid.failure.message).to eq("Invalid date format")

      outside = upsert(user_id: user[:id], days: [(Date.today + 9).iso8601])
      expect(outside.failure.message).to eq("Days must fall within the event date range")

      not_array = upsert(user_id: user[:id], days: "2026-01-01")
      expect(not_array.failure.message).to eq("days must be a list of dates")
    end

    it "normalizes a full-coverage or empty day set to whole-event NULL" do
      set_event_dates(2)
      all_days = (Date.today..(Date.today + 2)).map(&:iso8601)

      full = upsert(user_id: user[:id], days: all_days)
      expect(DB[:attendances].where(id: full.value![:attendance_id].to_s).get(:days)).to be_nil

      empty = upsert(user_id: TestFactories.user.tap { |u| membership_for(u) }[:id], days: [])
      expect(DB[:attendances].where(id: empty.value![:attendance_id].to_s).get(:days)).to be_nil
    end

    it "keeps days NULL on pending and declined rows even when provided" do
      set_event_dates

      result = upsert(user_id: user[:id], status: "declined", days: [(Date.today + 1).iso8601])

      row = DB[:attendances].where(id: result.value![:attendance_id].to_s).first
      expect(row[:status]).to eq("declined")
      expect(row[:days]).to be_nil
    end

    it "updates the existing row and keeps its id and original filer on conflict" do
      set_event_dates
      other = TestFactories.user
      other_membership = membership_for(other)
      first = upsert(user_id: user[:id])
      existing_id = first.value![:attendance_id].to_s

      second = upsert(user_id: user[:id], membership: other_membership, status: "declined")

      expect(second.value![:created]).to be false
      expect(second.value![:attendance_id].to_s).to eq(existing_id)
      row = DB[:attendances].where(id: existing_id).first
      expect(row[:status]).to eq("declined")
      expect(row[:created_by_user_id]).to eq(user[:id])
      expect(DB[:attendances].count).to eq(1)
    end

    it "blocks declining while the subject has expenses on the event" do
      set_event_dates
      upsert(user_id: user[:id])
      now = Time.now
      DB[:expenses].insert(
        id: SecureRandom.uuid, event_id: event[:id], user_id: user[:id], amount: 50,
        description: "Dinner", start_date: Date.today, end_date: Date.today + 1,
        created_at: now, updated_at: now
      )

      result = upsert(user_id: user[:id], status: "declined")

      expect(result.failure.message).to eq("You cannot decline while you have expenses on this event")
      expect(result.failure.http_status).to eq(403)
      expect(upsert(user_id: user[:id], status: "pending").success?).to be true
    end

    def expense_on(other_event, by: user)
      now = Time.now
      DB[:expenses].insert(
        id: SecureRandom.uuid, event_id: other_event[:id], user_id: by[:id], amount: 50,
        description: "Dinner", start_date: Date.today, end_date: Date.today + 1,
        created_at: now, updated_at: now
      )
    end

    it "only counts expenses and guests on this event against a decline" do
      set_event_dates
      other_event = TestFactories.event(workspace: workspace, user: user)
      expense_on(other_event)
      TestFactories.attendance(event: other_event, guest: TestFactories.guest(workspace: workspace), host: user)

      expect(upsert(user_id: user[:id], status: "declined").success?).to be true
    end

    it "only counts the member's own expenses against a decline" do
      set_event_dates
      other = TestFactories.user
      membership_for(other)
      expense_on(event, by: other)

      expect(upsert(user_id: user[:id], status: "declined").success?).to be true
    end

    it "lets a member go while a guest is declined" do
      set_event_dates
      TestFactories.attendance(event: event, guest: TestFactories.guest(workspace: workspace), host: user,
                               status: "declined"
      )

      expect(upsert(user_id: user[:id]).success?).to be true
    end

    it "blocks declining while the subject hosts going guests, but not pending ones" do
      set_event_dates
      upsert(user_id: user[:id])
      guest_row = TestFactories.guest(workspace: workspace)
      TestFactories.attendance(event: event, guest: guest_row, host: user, status: "going")

      blocked = upsert(user_id: user[:id], status: "declined")
      expect(blocked.failure.message).to eq("You cannot decline while you have guests going on this event")
      expect(blocked.failure.http_status).to eq(403)

      DB[:attendances].where(guest_id: guest_row[:id]).update(status: "pending", days: nil)
      allowed = upsert(user_id: user[:id], status: "declined")
      expect(allowed.success?).to be true
    end
  end

  describe "guest rows" do
    it "creates an attendance for an existing guest with the actor as default host" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      result = upsert(guest_id: guest_row[:id])

      row = DB[:attendances].where(id: result.value![:attendance_id].to_s).first
      expect(row[:guest_id]).to eq(guest_row[:id])
      expect(row[:user_id]).to be_nil
      expect(row[:host_user_id]).to eq(user[:id])
      expect(row[:created_by_user_id]).to eq(user[:id])
      expect(result.value!).to include(guest_id: guest_row[:id], guest_created: false)
    end

    it "stores a guest's days" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      result = upsert(guest_id: guest_row[:id], days: [(Date.today + 1).iso8601])

      expect(DB[:attendances].where(id: result.value![:attendance_id]).get(:days).to_a).to eq([(Date.today + 1).iso8601])
    end

    # The sender didn't touch the days, which someone else can have changed
    it "keeps the days a going guest has when asked to" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)
      theirs = [(Date.today + 2).iso8601]
      upsert(guest_id: guest_row[:id], days: theirs)

      upsert(guest_id: guest_row[:id], days: [(Date.today + 1).iso8601], keep_days: true)
      expect(DB[:attendances].where(guest_id: guest_row[:id]).get(:days).to_a).to eq(theirs)

      upsert(guest_id: guest_row[:id], days: nil)
      upsert(guest_id: guest_row[:id], days: theirs, keep_days: true)
      expect(DB[:attendances].where(guest_id: guest_row[:id]).get(:days)).to be_nil
    end

    it "takes the days given when the guest has none to keep" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)
      given = [(Date.today + 1).iso8601]
      upsert(guest_id: guest_row[:id], status: "declined")

      upsert(guest_id: guest_row[:id], days: given, keep_days: true)

      expect(DB[:attendances].where(guest_id: guest_row[:id]).get(:days).to_a).to eq(given)
    end

    it "blocks an inline guest, new or known, from going under a declined host" do
      set_event_dates
      known = TestFactories.guest(workspace: workspace)
      TestFactories.attendance(event: event, user: user, status: "declined")

      results = [{ "id" => SecureRandom.uuid, "name" => "Emma" }, { "id" => known[:id], "name" => "Emma" }].map do |guest|
        upsert(guest: guest)
      end

      expect(results.map { |r| r.failure.message }.uniq).to eq(["The host is marked as not attending this event"])
    end

    it "ignores a host for a member" do
      set_event_dates

      result = upsert(user_id: user[:id], host_user_id: TestFactories.user[:id])

      expect(DB[:attendances].where(id: result.value![:attendance_id]).get(:host_user_id)).to be_nil
    end

    it "takes an empty host as the actor" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      result = upsert(guest_id: guest_row[:id], host_user_id: "")

      expect(DB[:attendances].where(id: result.value![:attendance_id]).get(:host_user_id)).to eq(user[:id])
    end

    it "only counts the host's decline on this event" do
      set_event_dates
      TestFactories.attendance(event: TestFactories.event(workspace: workspace, user: user), user: user,
                               status: "declined"
      )

      expect(upsert(guest_id: TestFactories.guest(workspace: workspace)[:id]).success?).to be true
    end

    it "creates guest and attendance together from an inline payload, idempotently" do
      set_event_dates
      guest_id = SecureRandom.uuid
      attendance_id = SecureRandom.uuid

      result = upsert(guest: { "id" => guest_id, "name" => "Emma" }, attendance_id: attendance_id)

      expect(result.value![:created]).to be true
      guest = DB[:guests].where(id: guest_id).first
      expect(guest[:name]).to eq("Emma")
      expect(guest[:workspace_id]).to eq(workspace[:id])
      expect(guest[:placeholder]).to be false
      expect(guest[:created_by_user_id]).to eq(user[:id])
      expect(DB[:attendances].where(id: attendance_id).get(:guest_id)).to eq(guest_id)

      expect(result.value!).to include(guest_id: guest_id, guest_created: true)

      replay = upsert(guest: { "id" => guest_id, "name" => "Emma" }, attendance_id: attendance_id)
      expect(replay.value!).to include(created: false, guest_created: false)
      expect(DB[:guests].count).to eq(1)
      expect(DB[:attendances].count).to eq(1)
    end

    it "announces a guest it creates, and only then" do
      set_event_dates
      guest_id = SecureRandom.uuid
      allow(Broadcaster).to receive(:object_changed).and_call_original

      2.times { upsert(guest: { "id" => guest_id, "name" => "Emma" }) }

      expect(Broadcaster).to have_received(:object_changed).with("guest", guest_id).once
    end

    it "stamps a guest it creates with the time of the write" do
      set_event_dates
      at = Time.at(Time.now.to_i)
      allow(Time).to receive(:now).and_return(at)
      guest_id = SecureRandom.uuid

      upsert(guest: { "id" => guest_id, "name" => "Emma" })

      expect(DB[:guests].where(id: guest_id).get(:created_at)).to eq(at)
    end

    it "gives an inline guest without an id one of its own" do
      set_event_dates

      results = [{ "name" => "Emma" }, { "id" => "", "name" => "Ann" }].map { |guest| upsert(guest: guest) }

      guest_ids = results.map { |result| result.value![:guest_id] }
      expect(guest_ids).to all(match(UUID::REGEX))
      expect(DB[:guests].where(id: guest_ids).select_order_map(:name)).to eq(%w[Ann Emma])
    end

    it "trims an inline guest's name" do
      set_event_dates
      guest_id = SecureRandom.uuid

      upsert(guest: { "id" => guest_id, "name" => " Emma " })

      expect(DB[:guests].where(id: guest_id).get(:name)).to eq("Emma")
    end

    it "answers with a known inline guest's id" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)

      result = upsert(guest: { "id" => guest_row[:id], "name" => "Emma" })

      expect(result.value!).to include(guest_id: guest_row[:id], guest_created: false)
    end

    it "refuses an inline guest whose id belongs to another workspace" do
      set_event_dates
      foreign_guest = TestFactories.guest

      result = upsert(guest: { "id" => foreign_guest[:id], "name" => "Emma" })

      expect(result.failure.message).to eq("Guest is not part of this workspace")
      expect(DB[:attendances].count).to eq(0)
    end

    it "does not overwrite an existing guest's name from an inline replay" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace, name: "Emma")

      upsert(guest: { "id" => guest_row[:id], "name" => "Someone Else" })

      expect(DB[:guests].where(id: guest_row[:id]).get(:name)).to eq("Emma")
    end

    it "validates the inline guest name" do
      set_event_dates

      blank = upsert(guest: { "id" => SecureRandom.uuid, "name" => "  " })
      expect(blank.failure.message).to eq("Name is required")

      long = upsert(guest: { "id" => SecureRandom.uuid, "name" => "a" * 256 })
      expect(long.failure.message).to eq("Name is too long (maximum 255 characters)")

      nameless = upsert(guest: { "id" => SecureRandom.uuid })
      expect(nameless.failure.message).to eq("Name is required")
    end

    it "rejects guests from another workspace and unknown guest ids" do
      set_event_dates
      foreign_guest = TestFactories.guest

      foreign = upsert(guest_id: foreign_guest[:id])
      expect(foreign.failure.message).to eq("Guest is not part of this workspace")

      unknown = upsert(guest_id: SecureRandom.uuid)
      expect(unknown.failure.message).to eq("Guest not found")
      expect(unknown.failure.http_status).to eq(404)
    end

    it "[SYNC-G-506] blocks another member from sending a guest whose own host declined" do
      set_event_dates
      host = TestFactories.user
      host_membership = membership_for(host)
      guest_row = TestFactories.guest(workspace: workspace, created_by: host)
      upsert(guest_id: guest_row[:id], status: "pending", membership: host_membership, host_user_id: host[:id])
      TestFactories.attendance(event: event, user: host, status: "declined")

      result = upsert(guest_id: guest_row[:id], status: "going")

      expect(result.failure.message).to eq("The host is marked as not attending this event")
      expect(DB[:attendances].where(event_id: event[:id], guest_id: guest_row[:id]).get(:status)).to eq("pending")
    end

    it "[SYNC-G-506] keeps the host this guest has at this event, whatever other events and guests have" do
      set_event_dates
      host = TestFactories.user
      host_membership = membership_for(host)
      other = TestFactories.user
      other_membership = membership_for(other)
      guest_row = TestFactories.guest(workspace: workspace, created_by: host)
      other_guest = TestFactories.guest(workspace: workspace, created_by: other)
      # The rows that would mislead a lookup missing either condition come first
      later = TestFactories.event(workspace: workspace, user: user)
      DB[:events].where(id: later[:id]).update(start_date: Date.today, end_date: Date.today + 7)
      upsert(event_id: later[:id], guest_id: guest_row[:id], status: "pending", membership: other_membership,
             host_user_id: other[:id]
      )
      upsert(guest_id: other_guest[:id], status: "pending", membership: other_membership, host_user_id: other[:id])
      upsert(guest_id: guest_row[:id], status: "pending", membership: host_membership, host_user_id: host[:id])
      TestFactories.attendance(event: event, user: host, status: "declined")

      result = upsert(guest_id: guest_row[:id], status: "going")

      expect(result).to be_failure
      expect(result.failure.message).to eq("The host is marked as not attending this event")
    end

    it "requires an explicit host to be a workspace member" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)
      stranger = TestFactories.user

      result = upsert(guest_id: guest_row[:id], host_user_id: stranger[:id])

      expect(result.failure.message).to eq("Host is not a member of this workspace")
    end

    it "blocks a going guest whose host is marked as not attending" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)
      TestFactories.attendance(event: event, user: user, status: "declined")

      blocked = upsert(guest_id: guest_row[:id])
      expect(blocked.failure.message).to eq("The host is marked as not attending this event")
      expect(blocked.failure.http_status).to eq(403)

      # Only the going transition is guarded: parking or removing the guest
      # row still works under a declined host (date resets, guest removal).
      TestFactories.attendance(event: event, guest: guest_row, host: user)
      parked = upsert(guest_id: guest_row[:id], status: "pending")
      expect(parked.success?).to be true

      # A host who is pending (or has no row yet) is undecided, not absent.
      DB[:attendances].where(event_id: event[:id], user_id: user[:id]).update(status: "pending")
      allowed = upsert(guest_id: guest_row[:id])
      expect(allowed.success?).to be true
    end

    it "re-adds a removed guest by flipping the same row back to going" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)
      first = upsert(guest_id: guest_row[:id])
      existing_id = first.value![:attendance_id].to_s

      upsert(guest_id: guest_row[:id], status: "declined")
      readded = upsert(guest_id: guest_row[:id], attendance_id: SecureRandom.uuid)

      expect(readded.value![:attendance_id].to_s).to eq(existing_id)
      expect(DB[:attendances].where(id: existing_id).get(:status)).to eq("going")
      expect(DB[:attendances].count).to eq(1)
    end

    it "keeps the existing host unless a new one is passed explicitly" do
      set_event_dates
      guest_row = TestFactories.guest(workspace: workspace)
      other = TestFactories.user
      other_membership = membership_for(other)
      upsert(guest_id: guest_row[:id]) # hosted by `user`

      upsert(guest_id: guest_row[:id], membership: other_membership, days: [(Date.today + 1).iso8601])
      expect(DB[:attendances].where(guest_id: guest_row[:id]).get(:host_user_id)).to eq(user[:id])

      upsert(guest_id: guest_row[:id], membership: other_membership, host_user_id: other[:id])
      expect(DB[:attendances].where(guest_id: guest_row[:id]).get(:host_user_id)).to eq(other[:id])
    end
  end
end
