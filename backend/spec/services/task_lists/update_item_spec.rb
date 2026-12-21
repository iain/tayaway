# frozen_string_literal: true

require "spec_helper"

RSpec.describe TaskLists::UpdateItem do
  it "returns failure when item not found" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)

    result = described_class.call(task_list_id: list[:id], task_item_id: SecureRandom.uuid, membership: membership, completed: true)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Task item not found")
  end

  it "returns failure when item does not belong to list" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list1 = TestFactories.task_list(workspace: workspace, user: user)
    list2 = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list2, user: user)

    result = described_class.call(task_list_id: list1[:id], task_item_id: item[:id], membership: membership, completed: true)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Item does not belong to this list")
  end

  it "marks item as completed" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user)

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, completed: true)

    expect(result.success?).to be true
    updated_item = result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    expect(updated_item[:completedAt]).not_to be_nil
  end

  it "marks item as not completed" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user, completed_at: Time.now)

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, completed: false)

    expect(result.success?).to be true
    updated_item = result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    expect(updated_item[:completedAt]).to be_nil
  end

  it "returns failure when content is too long" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user, content: "Old content")

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, content: "a" * 501)

    expect(result.failure?).to be true
    expect(result.failure.message).to eq("Content is too long (maximum 500 characters)")
    expect(result.failure.http_status).to eq(400)
  end

  it "updates item content" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user, content: "Old content")

    result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, content: "New content")

    expect(result.success?).to be true
    updated_item = result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    expect(updated_item[:content]).to eq("New content")
  end

  describe "changing one thing about an item" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:done) { Time.utc(2026, 7, 1, 12) }
    let(:item) { TestFactories.task_item(task_list: list, user: user, content: "Tent", position: 1.0, completed_at: done) }
    let!(:neighbour) { TestFactories.task_item(task_list: list, user: user, content: "Stove", position: 2.0) }

    def row(id)
      DB[:task_items].where(id: id).first
    end

    it "changes the content and nothing else, of this item alone, and says when" do
      before = row(item[:id])

      result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, content: "Tarp")

      after = row(item[:id])
      expect(after.slice(:content, :completed_at, :position, :task_list_id))
        .to eq(content: "Tarp", completed_at: done, position: 1.0, task_list_id: list[:id])
      expect(after[:updated_at]).to be > before[:updated_at]
      expect(row(neighbour[:id]).slice(:content, :position)).to eq(content: "Stove", position: 2.0)
      expect(result.value![:objects].first[:permissions]).to include(:edit)
    end

    it "keeps the content when given none" do
      described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, content: "")

      expect(row(item[:id])[:content]).to eq("Tent")
    end

    it "moves this item alone within its list" do
      described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, position: 3.0)

      expect([row(item[:id])[:position], row(neighbour[:id])[:position]]).to eq([3.0, 2.0])
    end

    it "refuses a move to a list that doesn't exist" do
      result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: SecureRandom.uuid, position: 1.0
      )

      expect(result.failure.message).to eq("Target list not found")
      expect(row(item[:id])[:task_list_id]).to eq(list[:id])
    end

    it "refuses a move to another workspace's list" do
      elsewhere = TestFactories.task_list(workspace: TestFactories.workspace, user: user)

      result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: elsewhere[:id], position: 1.0
      )

      expect(result.failure.message).to eq("Target list is in a different workspace")
      expect(row(item[:id])[:task_list_id]).to eq(list[:id])
    end
  end

  it "records the change in the audit log" do
    workspace = TestFactories.workspace
    user = TestFactories.user
    membership = WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    list = TestFactories.task_list(workspace: workspace, user: user)
    item = TestFactories.task_item(task_list: list, user: user)

    described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, completed: true)

    expect(DB[:audit_log_entries].select_map(%i[service subject_type subject_id actor_user_id outcome]))
      .to eq([["TaskLists::UpdateItem", "task_item", item[:id], user[:id], "success"]])
  end

  describe "[SYNC-G-501] moving an item, whose list and position change together" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:from) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:to) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: from, user: user, position: 1.0) }

    it "[SYNC-G-507] moves the item to the other list at the position it was given, in one change" do
      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: to[:id], position: 7.5
      )

      expect(result.success?).to be true
      row = DB[:task_items].where(id: item[:id]).first
      expect([row[:task_list_id], row[:position]]).to eq([to[:id], 7.5])
    end

    it "[SYNC-G-507] refuses a move without a position, which would keep the old list's" do
      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: to[:id]
      )

      expect(result.failure.message).to eq("A moved item needs a position in its new list")
      expect(DB[:task_items].where(id: item[:id]).get(:task_list_id)).to eq(from[:id])
    end

    # A concurrent move that commits after this change's checks would
    # otherwise leave the item in its new list at a position from its old
    it "[SYNC-G-507] refuses a position for the old list once a concurrent move has taken the item away" do
      other = TestFactories.task_list(workspace: workspace, user: user)
      allow(described_class).to receive(:update_item).and_wrap_original do |original, *args|
        DB[:task_items].where(id: item[:id]).update(task_list_id: other[:id], position: 4.0)
        original.call(*args)
      end

      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    position: 2.5
      )

      expect(result.failure.message).to eq("Item does not belong to this list")
      row = DB[:task_items].where(id: item[:id]).first
      expect([row[:task_list_id], row[:position]]).to eq([other[:id], 4.0])
    end

    it "[SYNC-G-507] refuses a move once a concurrent move has taken the item away" do
      other = TestFactories.task_list(workspace: workspace, user: user)
      allow(described_class).to receive(:update_item).and_wrap_original do |original, *args|
        DB[:task_items].where(id: item[:id]).update(task_list_id: other[:id], position: 4.0)
        original.call(*args)
      end

      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    new_task_list_id: to[:id], position: 2.5
      )

      expect(result.failure.message).to eq("Item does not belong to this list")
      expect(DB[:task_items].where(id: item[:id]).get(:task_list_id)).to eq(other[:id])
    end

    it "[SYNC-G-502] still applies a content change after a concurrent move" do
      allow(described_class).to receive(:update_item).and_wrap_original do |original, *args|
        DB[:task_items].where(id: item[:id]).update(task_list_id: to[:id], position: 4.0)
        original.call(*args)
      end

      result = described_class.call(task_list_id: from[:id], task_item_id: item[:id], membership: membership,
                                    content: "Tent"
      )

      expect(result.success?).to be true
      row = DB[:task_items].where(id: item[:id]).first
      expect([row[:task_list_id], row[:position], row[:content]]).to eq([to[:id], 4.0, "Tent"])
    end
  end

  describe "due" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: list, user: user) }

    def update(**changes)
      described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, **changes)
    end

    def item_object(result)
      result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    end

    it "sets a due date with a time" do
      result = update(due: "2027-01-15T09:30:00", show_without_time: false)

      expect(item_object(result)).to include(due: "2027-01-15T09:30:00", showWithoutTime: false)
    end

    it "refuses anything but a JSCalendar LocalDateTime" do
      ["2027-01-15", "2027-02-30T00:00:00", "2027-01-15T09:30:00Z", "tomorrow", 20_270_115].each do |due|
        result = update(due: due)

        expect(result.failure.message).to eq("Due must be a date and time, like 2027-01-15T09:30:00"), due.inspect
      end
      expect(DB[:task_items].where(id: item[:id]).get(:due)).to be_nil
    end

    it "refuses a year a due date can't sensibly have" do
      ["0026-01-15T00:00:00", "1899-12-31T00:00:00", "3000-01-01T00:00:00"].each do |due|
        result = update(due: due)

        expect(result.failure&.message).to eq("Due must be between the years 1900 and 2999"), due
      end
    end

    it "sets a due date without a time" do
      result = update(due: "2027-01-15T00:00:00", show_without_time: true)

      expect(item_object(result)).to include(due: "2027-01-15T00:00:00", showWithoutTime: true)
    end

    # One way to write each day, so two copies of a task never disagree on it
    it "refuses a time on a due date shown without one" do
      result = update(due: "2027-01-15T09:30:00", show_without_time: true)

      expect(result.failure.message).to eq("A due date without a time must be at midnight")
    end

    context "with a due date set" do
      before { DB[:task_items].where(id: item[:id]).update(due: "2027-01-15T00:00:00", show_without_time: true) }

      it "removes it" do
        result = update(due: nil)

        expect(item_object(result)).to include(due: nil, showWithoutTime: false)
      end

      it "drops everyone's reminders on the task with it, as they count from the due date" do
        membership
        partner = TestFactories.user
        TestFactories.workspace_membership(workspace: workspace, user: partner)
        TestFactories.task_alert(task_item: item, user: user)
        TestFactories.task_alert(task_item: item, user: partner)

        update(due: nil)

        expect(DB[:task_alerts].where(task_item_id: item[:id]).count).to eq(0)
      end

      it "keeps it through other changes" do
        result = update(content: "Pay rent")

        expect(item_object(result)).to include(due: "2027-01-15T00:00:00", showWithoutTime: true)
      end
    end

    it "moves the reminders on the task with its due date" do
      allow(TaskAlerts::Schedule).to receive(:for_task_item)

      update(due: "2099-01-15T09:30:00", show_without_time: false)
      update(completed: false)
      update(content: "Renamed")

      expect(TaskAlerts::Schedule).to have_received(:for_task_item).with(item[:id]).twice
    end
  end

  describe "assignee" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:partner) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: list, user: user) }

    before { TestFactories.workspace_membership(workspace: workspace, user: partner) }

    def update(**changes)
      described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, **changes)
    end

    def item_object(result)
      result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    end

    it "assigns the task to a member" do
      result = update(assignee_user_id: partner[:id])

      expect(item_object(result)).to include(assigneeUserId: partner[:id])
    end

    it "refuses someone who isn't a member of the workspace" do
      outsider = TestFactories.user

      result = update(assignee_user_id: outsider[:id])

      expect(result.failure.message).to eq("Assignee must be a member of this workspace")
      expect(DB[:task_items].where(id: item[:id]).get(:assignee_user_id)).to be_nil
    end

    it "refuses an id that isn't a user's" do
      result = update(assignee_user_id: "not-a-uuid")

      expect(result.failure.message).to eq("Assignee must be a member of this workspace")
    end

    context "with an assignee" do
      before { DB[:task_items].where(id: item[:id]).update(assignee_user_id: partner[:id]) }

      it "unassigns it" do
        result = update(assignee_user_id: nil)

        expect(item_object(result)).to include(assigneeUserId: nil)
      end

      it "keeps it through other changes" do
        result = update(content: "Pay rent", completed: true)

        expect(item_object(result)).to include(assigneeUserId: partner[:id])
      end
    end
  end

  describe "who completed it" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: list, user: TestFactories.user) }

    def update(**changes)
      result = described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, **changes)
      result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == item[:id] }
    end

    it "records the member who completes it" do
      expect(update(completed: true)).to include(completedByUserId: user[:id])
    end

    it "forgets them when it's not done after all" do
      update(completed: true)

      expect(update(completed: false)).to include(completedAt: nil, completedByUserId: nil)
    end

    it "keeps them through other changes" do
      update(completed: true)

      expect(update(content: "Renamed")).to include(completedByUserId: user[:id])
    end
  end

  describe "note" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: list, user: user, content: "Milk") }

    def update(**changes)
      described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, **changes)
    end

    def note(result)
      result.value![:objects].find { |o| o[:id] == item[:id] }[:description]
    end

    it "keeps a note, as JSCalendar's description" do
      result = update(description: "The oat one,\nnot the soy")

      expect(note(result)).to eq("The oat one,\nnot the soy")
    end

    it "removes a note left empty or blank" do
      update(description: "Something")

      expect(note(update(description: "  \n "))).to be_nil
      expect(note(update(description: nil))).to be_nil
    end

    it "leaves the note alone when the update is about something else" do
      update(description: "Something")

      expect(note(update(content: "Oat milk"))).to eq("Something")
    end

    it "refuses a note that isn't text" do
      result = update(description: 5)

      expect(result.failure.message).to eq("Note must be text")
    end

    it "refuses a note longer than the long-text limit" do
      result = update(description: "a" * (ValidationLimits::LONG_TEXT + 1))

      expect(result.failure.message).to eq("Note is too long (maximum 5000 characters)")
    end
  end

  describe "repeat" do
    let(:workspace) { TestFactories.workspace }
    let(:user) { TestFactories.user }
    let(:membership) do
      WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: user)[:id])
    end
    let(:list) { TestFactories.task_list(workspace: workspace, user: user) }
    let(:item) { TestFactories.task_item(task_list: list, user: user, content: "Water the plants") }
    let(:today) { Timezones.today(DB[:workspaces].where(id: workspace[:id]).get(:timezone)) }
    let(:daily) { [{ "@type" => "RecurrenceRule", "frequency" => "daily" }] }

    def update(**changes)
      described_class.call(task_list_id: list[:id], task_item_id: item[:id], membership: membership, **changes)
    end

    def object(result, id)
      result.value![:objects].find { |o| o[:objectType] == "taskItem" && o[:id] == id }
    end

    it "sets a repeat with the due date it counts from" do
      result = update(due: "#{today.iso8601}T00:00:00", show_without_time: true, recurrence_rules: daily, repeat_from: "due")

      expect(object(result, item[:id])).to include(recurrenceRules: daily, repeatFrom: "due")
    end

    it "refuses a repeat without a due date" do
      result = update(recurrence_rules: daily, repeat_from: "due")

      expect(result.failure.message).to eq("A repeating task needs a due date")
    end

    it "refuses a rule outside what the app offers" do
      rules = [
        [{ "@type" => "RecurrenceRule", "frequency" => "hourly" }],
        [{ "@type" => "RecurrenceRule", "frequency" => "daily", "interval" => 0 }],
        [{ "@type" => "RecurrenceRule", "frequency" => "daily", "count" => 3 }],
        [{ "@type" => "RecurrenceRule", "frequency" => "weekly" }],
        [{ "@type" => "RecurrenceRule", "frequency" => "weekly", "byDay" => [{ "@type" => "NDay", "day" => "xx" }] }],
        [{ "@type" => "RecurrenceRule", "frequency" => "monthly", "byMonthDay" => [32], "skip" => "backward" }],
        [{ "@type" => "RecurrenceRule", "frequency" => "monthly", "byMonthDay" => [15] }],
        [{ "@type" => "RecurrenceRule", "frequency" => "yearly", "byMonth" => ["2"], "byMonthDay" => [30], "skip" => "backward" }],
        daily + daily,
        "daily"
      ]
      rules.each do |rule|
        result = update(due: "2027-01-15T00:00:00", show_without_time: true, recurrence_rules: rule, repeat_from: "due")

        expect(result.failure&.message).to eq("Repeat isn't one the app offers"), rule.inspect
      end
    end

    it "counts from completion only by how often" do
      weekly_on_monday = [{ "@type" => "RecurrenceRule", "frequency" => "weekly",
                            "byDay" => [{ "@type" => "NDay", "day" => "mo" }] }]

      result = update(due: "2027-01-15T00:00:00", show_without_time: true,
                      recurrence_rules: weekly_on_monday, repeat_from: "completion"
      )

      expect(result.failure.message).to eq("Repeat isn't one the app offers")
    end

    it "refuses a repeat on a task that is done" do
      DB[:task_items].where(id: item[:id]).update(completed_at: Time.now, due: "#{today.iso8601}T00:00:00")

      result = update(recurrence_rules: daily, repeat_from: "due")

      expect(result.failure.message).to eq("A done task doesn't repeat")
    end

    context "with a repeating task" do
      before do
        membership
        DB[:task_items].where(id: item[:id]).update(
          due: "#{today.iso8601}T09:00:00", recurrence_rules: Sequel.pg_jsonb(daily), repeat_from: "due",
          assignee_user_id: user[:id]
        )
      end

      it "brings it back for the next day once done, with the id the app chose" do
        next_id = SecureRandom.uuid

        result = update(completed: true, next_id: next_id)

        expect(object(result, item[:id])).to include(recurrenceRules: nil, repeatFrom: nil)
        expect(object(result, item[:id])[:completedAt]).not_to be_nil
        expect(object(result, next_id)).to include(
          content: "Water the plants", taskListId: list[:id], assigneeUserId: user[:id],
          due: "#{(today + 1).iso8601}T09:00:00", recurrenceRules: daily, repeatFrom: "due", completedAt: nil
        )
      end

      it "brings its note along" do
        DB[:task_items].where(id: item[:id]).update(description: "Blue can, not the hose")
        next_id = SecureRandom.uuid

        result = update(completed: true, next_id: next_id)

        expect(object(result, next_id)).to include(description: "Blue can, not the hose")
      end

      it "brings it back without an id from the app too" do
        update(completed: true)

        expect(DB[:task_items].where(task_list_id: list[:id], completed_at: nil).count).to eq(1)
      end

      it "refuses an id that isn't one" do
        result = update(completed: true, next_id: "abc")

        expect(result.failure.message).to eq("Next id must be a UUID")
      end

      it "brings it back only once, not for a task already done" do
        DB[:task_items].where(id: item[:id]).update(completed_at: Time.now)

        update(completed: true, next_id: SecureRandom.uuid)

        expect(DB[:task_items].where(task_list_id: list[:id]).count).to eq(1)
      end

      it "puts the next one just after it, before the task that followed" do
        DB[:task_items].where(id: item[:id]).update(position: 3.0)
        TestFactories.task_item(task_list: list, user: user, position: 4.0)
        next_id = SecureRandom.uuid

        update(completed: true, next_id: next_id)

        expect(DB[:task_items].where(id: next_id).get(:position)).to eq(3.5)
      end

      it "refuses an id another task has" do
        other = TestFactories.task_item(task_list: list, user: user)

        result = update(completed: true, next_id: other[:id])

        expect(result.failure?).to be true
        expect(DB[:task_items].where(id: item[:id]).get(:completed_at)).to be_nil
      end

      it "moves everyone's reminders on to the next one" do
        allow(TaskAlerts::Schedule).to receive(:for_task_item)
        alert = TestFactories.task_alert(task_item: item, user: user)
        next_id = SecureRandom.uuid

        update(completed: true, next_id: next_id)

        expect(DB[:task_alerts].where(id: alert[:id]).get(:task_item_id)).to eq(next_id)
        expect(TaskAlerts::Schedule).to have_received(:for_task_item).with(next_id)
      end

      it "drops the repeat with the due date" do
        result = update(due: nil)

        expect(object(result, item[:id])).to include(recurrenceRules: nil, repeatFrom: nil)
      end

      it "stops repeating" do
        result = update(recurrence_rules: nil)

        expect(object(result, item[:id])).to include(recurrenceRules: nil, repeatFrom: nil)
      end
    end

    it "creates nothing when a task that doesn't repeat is done" do
      update(completed: true, next_id: SecureRandom.uuid)

      expect(DB[:task_items].where(task_list_id: list[:id]).count).to eq(1)
    end
  end
end
