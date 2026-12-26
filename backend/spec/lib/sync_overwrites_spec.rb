# frozen_string_literal: true

require "spec_helper"

RSpec.describe SyncOverwrites do
  let(:workspace) { TestFactories.workspace }
  let(:me) { TestFactories.user }
  let(:workspace_author) { TestFactories.user(name: "Workspace author") }
  let(:user_scope_author) { TestFactories.user(name: "User scope author") }
  let(:membership) { TestFactories.workspace_membership(workspace: workspace, user: me, role: "admin") }

  before do
    TestFactories.workspace_membership(workspace: workspace, user: workspace_author, role: "member")
    TestFactories.workspace_membership(workspace: workspace, user: user_scope_author, role: "member")
    membership
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
  end

  def seen_request(values)
    base = { objectType: "member", objectId: membership[:id], values: values }
    Struct.new(:env).new({ "HTTP_SYNC_BASE" => URI.encode_www_form_component(base.to_json) })
  end

  def base_request(object_type, object_id, values)
    base = { objectType: object_type, objectId: object_id, values: values }
    Struct.new(:env).new({ "HTTP_SYNC_BASE" => URI.encode_www_form_component(base.to_json) })
  end

  # Applies `change` to the row as `by`, who saw `seen`, as a mutation does
  def mutate(by, object_type, object_id, seen, &change)
    user = User.find(by[:id])
    state = described_class.before(base_request(object_type, object_id, seen), user)
    yield
    described_class.report(state, user)
  end

  def change_role(by, role, seen:)
    seen_state = described_class.before(seen_request({ role: seen }), User.find(by[:id]))
    DB[:workspace_memberships].where(id: membership[:id]).update(role: role)
    described_class.report(seen_state, User.find(by[:id]))
  end

  # SYNC-G-604: the likely cause of a rejection is whoever set the value
  # the rejected change didn't see
  # A concurrent mutation of the same object then waits, and judges against
  # this one's values rather than the ones both read
  it "[SYNC-G-504] locks the object it reads what the user saw against" do
    sql = []
    logger = Object.new
    logger.define_singleton_method(:info) { |message| sql << message.to_s }
    %i[debug warn error].each { |level| logger.define_singleton_method(level) { |*| nil } }
    DB.loggers << logger

    described_class.before(seen_request({ role: "admin" }), User.find(me[:id]))

    DB.loggers.delete(logger)
    expect(sql).to include(a_string_matching(/FROM "workspace_memberships" WHERE \("id" = .*FOR UPDATE/))
  end

  it "names the user who set the value a rejected change didn't see" do
    change_role(workspace_author, "member", seen: "admin")
    change_role(user_scope_author, "admin", seen: "member")

    seen = described_class.before(seen_request({ role: "member" }), User.find(me[:id]))

    expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to eq("User scope author")
  end

  it "names nobody when the value was set outside a tracked update" do
    change_role(workspace_author, "member", seen: "admin")
    DB[:workspace_memberships].where(id: membership[:id]).update(role: "admin")

    seen = described_class.before(seen_request({ role: "member" }), User.find(me[:id]))

    expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to be_nil
  end

  describe "what the user saw" do
    def seen_with(raw)
      described_class.before(Struct.new(:env).new({ "HTTP_SYNC_BASE" => raw }), User.find(me[:id]))
    end

    def encoded(base)
      URI.encode_www_form_component(base.to_json)
    end

    it "is read for an object in the user's workspace, the workspace itself included" do
      seen = seen_with(encoded(objectType: "workspace", objectId: workspace[:id], values: { name: "Old" }))

      expect(seen).to have_attributes(id: workspace[:id].to_s, workspace_id: workspace[:id].to_s, values: { "name" => "Old" })
      expect(seen.before).to include(id: workspace[:id].to_s)
    end

    def valid_base
      { objectType: "workspace", objectId: workspace[:id], values: { name: "Old" } }
    end

    it "is read from a valid base, which the cases below each break in one way" do
      expect(seen_with(encoded(valid_base))).not_to be_nil
    end

    {
      "isn't JSON" => ->(_base) { "%7Bnot" },
      "isn't percent-encoded properly" => ->(_base) { "%E0%A4%A" },
      "is a JSON list" => ->(_base) { URI.encode_www_form_component("[]") },
      "is a JSON number" => ->(_base) { URI.encode_www_form_component("5") },
      "is a JSON string" => ->(_base) { URI.encode_www_form_component('"objectType"') },
      "names a type nobody syncs" => ->(base) { base.merge(objectType: "nope") },
      "names no type" => ->(base) { base.except(:objectType) },
      "gives values that aren't an object" => ->(base) { base.merge(values: "Old") },
      "gives values as a list" => ->(base) { base.merge(values: []) },
      "gives no values" => ->(base) { base.except(:values) },
      "gives an id that isn't a UUID" => ->(base) { base.merge(objectId: "1") },
      "gives a number as the id" => ->(base) { base.merge(objectId: 1) },
      "gives no id" => ->(base) { base.except(:objectId) }
    }.each do |what, broken|
      it "is ignored when the header #{what}" do
        raw = broken.call(valid_base)
        raw = encoded(raw) if raw.is_a?(Hash)

        expect(seen_with(raw)).to be_nil
      end
    end

    it "is ignored for a workspace the user doesn't belong to" do
      other = TestFactories.workspace

      expect(seen_with(encoded(objectType: "workspace", objectId: other[:id], values: { name: "Old" }))).to be_nil
    end
  end

  describe "reading the base" do
    def request_with(base)
      Struct.new(:env).new({ "HTTP_SYNC_BASE" => URI.encode_www_form_component(base.to_json) })
    end

    it "is nothing without a header" do
      expect(described_class.before(Struct.new(:env).new({}), User.find(me[:id]))).to be_nil
    end

    it "is nothing for an object that doesn't exist" do
      seen = described_class.before(request_with(objectType: "taskList", objectId: SecureRandom.uuid, values: {}), User.find(me[:id]))

      expect(seen).to be_nil
    end

    it "finds the object when its id is written in uppercase" do
      list = TestFactories.task_list(workspace: workspace, user: me, name: "Old")
      seen = described_class.before(request_with(objectType: "taskList", objectId: list[:id].to_s.upcase, values: { name: "Old" }),
                                    User.find(me[:id])
                                   )

      expect(seen.before).to include(id: list[:id].to_s, name: "Old")
    end

    it "keeps the object as serialized, its type, and the workspace from its row" do
      list = TestFactories.task_list(workspace: workspace, user: me, name: "Groceries")

      seen = described_class.before(request_with(objectType: "taskList", objectId: list[:id], values: { name: "Old" }),
                                    User.find(me[:id])
                                   )

      expect(seen.entry).to eq(ObjectRegistry::BY_CLIENT_TYPE.fetch("taskList"))
      expect(seen.workspace_id).to eq(workspace[:id].to_s)
      expect(seen.before).to include(id: list[:id].to_s, objectType: "taskList", name: "Groceries")
    end
  end

  describe "telling the author of a replaced value" do
    let(:list) { TestFactories.task_list(workspace: workspace, user: me, name: "Groceries") }

    before { allow(Notifications::Dispatch).to receive(:call) }

    def rename(by, to, seen:)
      user = User.find(by[:id])
      request = Struct.new(:env).new({ "HTTP_SYNC_BASE" => URI.encode_www_form_component(
        { objectType: "taskList", objectId: list[:id], values: { name: seen } }.to_json
      ) }
                                    )
      state = described_class.before(request, user)
      DB[:task_lists].where(id: list[:id]).update(name: to)
      described_class.report(state, user)
    end

    def authors
      DB[:sync_field_authors].where(object_id: list[:id]).select_map(%i[object_type field user_id value_digest])
    end

    it "records who set each field it changed, with a digest of the value" do
      rename(workspace_author, "Shopping", seen: "Groceries")

      expect(authors).to eq([["task_list", "name", workspace_author[:id], Digest::SHA256.hexdigest(JSON.dump("Shopping"))]])
    end

    it "records nothing for a field the mutation left as it was" do
      rename(workspace_author, "Groceries", seen: "Groceries")

      expect(authors).to eq([])
    end

    it "takes over the record when someone sets the field again" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(user_scope_author, "Market", seen: "Shopping")

      expect(authors.map { |row| row[2] }).to eq([user_scope_author[:id]])
    end

    it "tells them what their value was, on what, and who replaced it" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(me, "Market", seen: "Groceries")

      expect(Notifications::Dispatch).to have_received(:call).once.with(
        kind: :change_overwritten, user_id: workspace_author[:id], workspace_id: workspace[:id].to_s,
        data: { object_label: "Shopping", field_label: "name", your_value: "Shopping",
                by_name: "Test User", href: APP_CONFIG.frontend_url.to_s }
      )
    end

    it "names someone without a name as Someone" do
      DB[:users].where(id: me[:id]).update(name: nil)
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(me, "Market", seen: "Groceries")

      expect(Notifications::Dispatch).to have_received(:call).with(hash_including(data: hash_including(by_name: "Someone")))
    end

    it "tells nobody when the replacing user had seen the value" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(me, "Market", seen: "Shopping")

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "tells nobody when the mutation put the value back as it was" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(me, "Shopping", seen: "Groceries")

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "doesn't tell the author about their own change" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(workspace_author, "Market", seen: "Groceries")

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "doesn't tell an author who has left the workspace" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      DB[:workspace_memberships].where(user_id: workspace_author[:id]).delete
      rename(me, "Market", seen: "Groceries")

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "matches a long value by its digest" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      rename(me, "Market", seen: { sha256: Digest::SHA256.hexdigest("Shopping") })
      rename(user_scope_author, "Bazaar", seen: { sha256: Digest::SHA256.hexdigest("Something else") })

      expect(Notifications::Dispatch).to have_received(:call).once.with(hash_including(user_id: me[:id]))
    end

    it "matches a long list by the digest of its JSON" do
      attendance = TestFactories.attendance(event: TestFactories.event(workspace: workspace, user: me), user: me, days: [])
      chosen = (0...30).map { |offset| (Date.new(2027, 1, 1) + offset).iso8601 }
      choose = ->(days) { DB[:attendances].where(id: attendance[:id]).update(days: Sequel.pg_jsonb(days)) }
      mutate(workspace_author, "attendance", attendance[:id], { days: [] }) { choose.call(chosen) }
      mutate(me, "attendance", attendance[:id], { days: { sha256: Digest::SHA256.hexdigest(JSON.generate(chosen)) } }) do
        choose.call(chosen.first(2))
      end
      mutate(user_scope_author, "attendance", attendance[:id], { days: { sha256: Digest::SHA256.hexdigest("[]") } }) do
        choose.call([])
      end

      expect(Notifications::Dispatch).to have_received(:call).once
      expect(Notifications::Dispatch).to have_received(:call).with(hash_including(user_id: me[:id]))
    end

    it "finds the author of this object's field only" do
      other = TestFactories.task_list(workspace: workspace, user: me, name: "Groceries")
      rename(workspace_author, "Shopping", seen: "Groceries")
      DB[:task_lists].where(id: other[:id]).update(name: "Shopping")
      mutate(me, "taskList", other[:id], { name: "Groceries" }) { DB[:task_lists].where(id: other[:id]).update(name: "Market") }

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    describe "on a task's people" do
      let(:item) { TestFactories.task_item(task_list: list, user: me) }

      def set_item(by, seen, changes)
        mutate(by, "taskItem", item[:id], seen) { DB[:task_items].where(id: item[:id]).update(changes) }
      end

      it "names the task by its text, and its note as a note" do
        DB[:task_items].where(id: item[:id]).update(content: "Milk")
        set_item(workspace_author, { description: nil }, description: "The soy one")
        set_item(me, { description: nil }, description: "The oat one")

        expect(Notifications::Dispatch).to have_received(:call).once.with(
          hash_including(data: hash_including(object_label: "Milk", field_label: "note", your_value: "The soy one"))
        )
      end

      it "names the assignee they chose, not their id" do
        set_item(workspace_author, { assigneeUserId: nil }, assignee_user_id: user_scope_author[:id])
        set_item(me, { assigneeUserId: nil }, assignee_user_id: me[:id])

        expect(Notifications::Dispatch).to have_received(:call).once.with(
          hash_including(data: hash_including(field_label: "assignee", your_value: "User scope author"))
        )
      end

      it "says nobody for an assignee they removed" do
        DB[:task_items].where(id: item[:id]).update(assignee_user_id: me[:id])
        set_item(workspace_author, { assigneeUserId: me[:id] }, assignee_user_id: nil)
        set_item(me, { assigneeUserId: me[:id] }, assignee_user_id: user_scope_author[:id])

        expect(Notifications::Dispatch).to have_received(:call).once.with(
          hash_including(data: hash_including(field_label: "assignee", your_value: "nobody"))
        )
      end

      it "tells about a contested completion once, not again for who completed it" do
        done = Time.now
        set_item(workspace_author, { completedAt: nil, completedByUserId: nil },
                 completed_at: done, completed_by_user_id: workspace_author[:id]
        )
        set_item(me, { completedAt: nil, completedByUserId: nil },
                 completed_at: done + 1, completed_by_user_id: me[:id]
        )

        expect(Notifications::Dispatch).to have_received(:call).once
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "completed at"))
        )
      end

      it "tells about a replaced repeat once, in words" do
        daily = Sequel.pg_jsonb([{ "@type" => "RecurrenceRule", "frequency" => "daily" }])
        every_other_week = Sequel.pg_jsonb([{ "@type" => "RecurrenceRule", "frequency" => "weekly", "interval" => 2 }])
        set_item(workspace_author, { recurrenceRules: nil, repeatFrom: nil },
                 recurrence_rules: daily, repeat_from: "completion"
        )
        set_item(me, { recurrenceRules: nil, repeatFrom: nil },
                 recurrence_rules: every_other_week, repeat_from: "due"
        )

        expect(Notifications::Dispatch).to have_received(:call).once
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "repeat", your_value: "daily"))
        )
      end

      it "says what to count from when only that was replaced" do
        daily = Sequel.pg_jsonb([{ "@type" => "RecurrenceRule", "frequency" => "daily" }])
        DB[:task_items].where(id: item[:id]).update(recurrence_rules: daily, repeat_from: "due")
        set_item(workspace_author, { repeatFrom: "due" }, repeat_from: "completion")
        set_item(me, { repeatFrom: "due" }, repeat_from: "due")

        expect(Notifications::Dispatch).to have_received(:call).once.with(
          hash_including(data: hash_including(field_label: "repeat", your_value: "counting from when it’s done"))
        )
      end

      it "says no repeat for one they stopped" do
        weekly = Sequel.pg_jsonb([{ "@type" => "RecurrenceRule", "frequency" => "weekly", "interval" => 2 }])
        DB[:task_items].where(id: item[:id]).update(recurrence_rules: weekly, repeat_from: "completion")
        set_item(workspace_author, { recurrenceRules: weekly.to_a, repeatFrom: "completion" },
                 recurrence_rules: nil, repeat_from: nil
        )
        set_item(me, { recurrenceRules: weekly.to_a, repeatFrom: "completion" },
                 recurrence_rules: Sequel.pg_jsonb([{ "@type" => "RecurrenceRule", "frequency" => "daily" }]), repeat_from: "completion"
        )

        expect(Notifications::Dispatch).to have_received(:call).once.with(
          hash_including(data: hash_including(field_label: "repeat", your_value: "no repeat"))
        )
      end
    end

    describe "on who does a chore" do
      let(:event) { TestFactories.event(workspace: workspace, user: me) }
      let(:mine) { TestFactories.attendance(event: event, user: me) }
      let(:assignment) do
        chore = TestFactories.chore(chore_roster: TestFactories.chore_roster(event: event, user: me), name: "Dishes")
        TestFactories.chore_assignment(chore: chore, user: me, attendance: mine, date: Date.new(2027, 3, 5))
      end

      # By someone who still saw it as mine
      def hand_over(by, to)
        mutate(by, "choreAssignment", assignment[:id], { attendanceId: mine[:id], userId: me[:id] }) do
          DB[:chore_assignments].where(id: assignment[:id]).update(attendance_id: to[:id], user_id: to[:user_id])
        end
      end

      it "tells once, with the name of the chore and of the person they chose" do
        hand_over(workspace_author, TestFactories.attendance(event: event, user: user_scope_author))
        hand_over(me, TestFactories.attendance(event: event, user: workspace_author))

        expect(Notifications::Dispatch).to have_received(:call).once
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(object_label: "Dishes on March 5", field_label: "person", your_value: "User scope author"))
        )
      end

      it "names a guest they chose" do
        guest = TestFactories.guest(workspace: workspace, name: "Emma")
        hand_over(workspace_author, TestFactories.attendance(event: event, guest: guest, host: me))
        hand_over(me, TestFactories.attendance(event: event, user: workspace_author))

        expect(Notifications::Dispatch).to have_received(:call).once
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "person", your_value: "Emma"))
        )
      end

      it "calls a person without a name Someone" do
        DB[:users].where(id: user_scope_author[:id]).update(name: nil)
        hand_over(workspace_author, TestFactories.attendance(event: event, user: user_scope_author))
        hand_over(me, TestFactories.attendance(event: event, user: workspace_author))

        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "person", your_value: "Someone"))
        )
      end
    end

    describe "on someone's attendance" do
      let(:attendance) do
        TestFactories.attendance(event: TestFactories.event(workspace: workspace, user: me), user: me, days: ["2027-03-05"])
      end

      def answer(by, seen, changes)
        mutate(by, "attendance", attendance[:id], seen) { DB[:attendances].where(id: attendance[:id]).update(changes) }
      end

      it "says the whole event when they chose no days, and else which days" do
        answer(workspace_author, { days: ["2027-03-05"] }, days: nil)
        answer(me, { days: ["2027-03-05"] }, days: Sequel.pg_jsonb(%w[2027-03-06 2027-03-07]))
        answer(workspace_author, { days: nil }, days: nil)

        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(user_id: workspace_author[:id], data: hash_including(field_label: "days", your_value: "the whole event"))
        )
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(user_id: me[:id], data: hash_including(field_label: "days", your_value: "March 6, March 7"))
        )
      end

      it "tells which days they had chosen when someone declined instead" do
        seen = { status: "pending", days: nil }
        DB[:attendances].where(id: attendance[:id]).update(status: "pending", days: nil)
        answer(workspace_author, seen, status: "going", days: Sequel.pg_jsonb(["2027-03-06"]))
        answer(me, seen, status: "declined", days: nil)

        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "status", your_value: "going"))
        )
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "days", your_value: "March 6"))
        )
      end

      it "tells about a replaced decline once, as it has no days" do
        seen = { status: "going", days: ["2027-03-05"] }
        answer(workspace_author, seen, status: "declined", days: nil)
        answer(me, seen, status: "going", days: Sequel.pg_jsonb(["2027-03-06"]))

        expect(Notifications::Dispatch).to have_received(:call).once
        expect(Notifications::Dispatch).to have_received(:call).with(
          hash_including(data: hash_including(field_label: "status", your_value: "declined"))
        )
      end
    end

    it "tells about a replaced location once, not again for its coordinates" do
      event = TestFactories.event(workspace: workspace, user: me)
      seen = { locationName: nil, latitude: nil, longitude: nil }
      move = lambda do |by, name, longitude|
        mutate(by, "event", event[:id], seen) do
          DB[:events].where(id: event[:id])
                     .update(location_name: name, location_coordinates: Sequel.lit("point(?, ?)", longitude, longitude + 40))
        end
      end
      move.call(workspace_author, "Texel", 4.8)
      move.call(me, "Berlin", 13.4)

      expect(Notifications::Dispatch).to have_received(:call).once
      expect(Notifications::Dispatch).to have_received(:call).with(
        hash_including(data: hash_including(field_label: "location name", your_value: "Texel"))
      )
    end

    it "says whether they had pinned a chore's person" do
      assignment = TestFactories.chore_assignment(
        chore: TestFactories.chore(chore_roster: TestFactories.chore_roster(event: TestFactories.event(workspace: workspace, user: me)))
      )
      pin = lambda do |by, seen, pinned|
        mutate(by, "choreAssignment", assignment[:id], { pinned: seen }) do
          DB[:chore_assignments].where(id: assignment[:id]).update(pinned: pinned)
        end
      end
      pin.call(workspace_author, false, true)
      pin.call(me, false, false)
      pin.call(workspace_author, true, true)

      expect(Notifications::Dispatch).to have_received(:call).with(
        hash_including(user_id: workspace_author[:id], data: hash_including(field_label: "pin", your_value: "on"))
      )
      expect(Notifications::Dispatch).to have_received(:call).with(
        hash_including(user_id: me[:id], data: hash_including(field_label: "pin", your_value: "off"))
      )
    end

    it "finds the author of this type's field only" do
      DB[:sync_field_authors].insert(object_type: "event", object_id: list[:id], field: "name",
                                     user_id: workspace_author[:id], value_digest: Digest::SHA256.hexdigest(JSON.dump("Groceries"))
      )
      rename(me, "Market", seen: "Old")

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "finds the author of this field only" do
      event = TestFactories.event(workspace: workspace, user: me, name: "Park")
      mutate(workspace_author, "event", event[:id], { locationName: nil }) { DB[:events].where(id: event[:id]).update(location_name: "Park") }
      mutate(me, "event", event[:id], { name: "Old" }) { DB[:events].where(id: event[:id]).update(name: "Beach") }

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "finds no author for a value set without a base since" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      DB[:task_lists].where(id: list[:id]).update(name: "Untracked")
      rename(me, "Market", seen: "Groceries")

      expect(Notifications::Dispatch).not_to have_received(:call)
    end

    it "notes when the record was taken over" do
      rename(workspace_author, "Shopping", seen: "Groceries")
      DB[:sync_field_authors].update(set_at: Time.now - 86_400)
      rename(user_scope_author, "Market", seen: "Shopping")

      expect(DB[:sync_field_authors].get(:set_at)).to be > Time.now - 60
    end

    it "ignores a field the object doesn't have" do
      mutate(me, "taskList", list[:id], { bogus: 1, name: "Groceries" }) { DB[:task_lists].where(id: list[:id]).update(name: "Market") }

      expect(authors.map { |row| row[1] }).to eq(["name"])
    end

    it "copes with an object the mutation removed" do
      expect do
        mutate(me, "taskList", list[:id], { name: "Groceries" }) { DB[:task_lists].where(id: list[:id]).delete }
      end.not_to raise_error
    end

    it "doesn't match a digest against a value that isn't text" do
      event = TestFactories.event(workspace: workspace, user: me, name: "Party")
      DB[:events].where(id: event[:id]).update(location_name: "Park")
      mutate(workspace_author, "event", event[:id], { locationName: "Park" }) { DB[:events].where(id: event[:id]).update(location_name: nil) }

      expect do
        mutate(me, "event", event[:id], { locationName: { sha256: Digest::SHA256.hexdigest("") } }) do
          DB[:events].where(id: event[:id]).update(location_name: "Beach")
        end
      end.not_to raise_error
      expect(Notifications::Dispatch).to have_received(:call).with(hash_including(data: hash_including(your_value: "")))
    end

    it "does nothing without a base" do
      expect { described_class.report(nil, User.find(me[:id])) }.not_to raise_error
    end
  end

  describe "labels in the notice" do
    before { allow(Notifications::Dispatch).to receive(:call) }

    def overwrite(object_type, object_id, field, theirs:, mine:, seen:, &write)
      mutate(workspace_author, object_type, object_id, { field => seen }) { yield(theirs) }
      mutate(me, object_type, object_id, { field => seen }) { yield(mine) }
    end

    it "names the object, spaces each word of the field, and gives the author's value as text" do
      chore = TestFactories.chore(chore_roster: TestFactories.chore_roster(event: TestFactories.event(workspace: workspace, user: me)),
                                  name: "Dishes", people_per_day: 1
      )
      overwrite("chore", chore[:id], :peoplePerDay, theirs: 2, mine: 3, seen: 1) do |value|
        DB[:chores].where(id: chore[:id]).update(people_per_day: value)
      end

      expect(Notifications::Dispatch).to have_received(:call).with(
        hash_including(data: hash_including(object_label: "Dishes", field_label: "people per day", your_value: "2"))
      )
    end

    it "calls a description a note only on a task" do
      event = TestFactories.event(workspace: workspace, user: me)
      overwrite("event", event[:id], :description, theirs: "Bring snacks", mine: "Bring drinks", seen: nil) do |value|
        DB[:events].where(id: event[:id]).update(description: value)
      end

      expect(Notifications::Dispatch).to have_received(:call).with(
        hash_including(data: hash_including(field_label: "description", your_value: "Bring snacks"))
      )
    end

    it "names an object without a name by its type" do
      range = TestFactories.date_range(date_poll: TestFactories.date_poll(event: TestFactories.event(workspace: workspace, user: me)))
      seen = range_start(range)
      overwrite("dateRange", range[:id], :startDate, theirs: Date.today + 1, mine: Date.today + 2, seen: seen) do |value|
        DB[:date_ranges].where(id: range[:id]).update(start_date: value)
      end

      expect(Notifications::Dispatch).to have_received(:call).with(hash_including(data: hash_including(object_label: "dateRange")))
    end

    def range_start(range)
      PoolSerializer.new.tap { |pool| pool.add("date_range", DateRange.find(range[:id])) }
                    .to_a.find { |slot| slot[:id] == range[:id].to_s }.fetch(:startDate)
    end
  end

  describe "the likely cause of a rejection" do
    it "is nobody without a base, or when nothing it touched changed" do
      seen = described_class.before(seen_request({ role: "admin" }), User.find(me[:id]))

      expect(described_class.conflict_author_name(nil, User.find(me[:id]))).to be_nil
      expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to be_nil
    end

    it "is nobody when the user had seen the value its author set" do
      change_role(workspace_author, "member", seen: "admin")

      seen = described_class.before(seen_request({ role: "member" }), User.find(me[:id]))

      expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to be_nil
    end

    it "is the author of any changed field, past fields whose value nobody tracked" do
      event = TestFactories.event(workspace: workspace, user: me, name: "Party")
      base = { name: "Party", locationName: nil }
      DB[:events].where(id: event[:id]).update(name: "Feast")
      author = User.find(workspace_author[:id])
      first = described_class.before(base_request("event", event[:id], { locationName: nil }), author)
      DB[:events].where(id: event[:id]).update(location_name: "Park")
      described_class.report(first, author)

      seen = described_class.before(base_request("event", event[:id], base), User.find(me[:id]))

      expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to eq("Workspace author")
    end

    it "is nobody when the user saw the value as its digest" do
      change_role(workspace_author, "member", seen: "admin")

      seen = described_class.before(seen_request({ role: { sha256: Digest::SHA256.hexdigest("member") } }), User.find(me[:id]))

      expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to be_nil
    end

    it "passes over a field the object doesn't have" do
      change_role(workspace_author, "member", seen: "admin")

      seen = described_class.before(seen_request({ bogus: 1, role: "admin" }), User.find(me[:id]))

      expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to eq("Workspace author")
    end

    it "is named Someone when they have no name" do
      change_role(workspace_author, "member", seen: "admin")
      DB[:users].where(id: workspace_author[:id]).update(name: nil)

      seen = described_class.before(seen_request({ role: "admin" }), User.find(me[:id]))

      expect(described_class.conflict_author_name(seen, User.find(me[:id]))).to eq("Someone")
    end
  end

  it "keeps its steps private" do
    expect(%i[parse_base seen_by serialized notify].select { |name| described_class.respond_to?(name) }).to eq([])
  end
end
