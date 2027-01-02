# frozen_string_literal: true

require "spec_helper"

# Some objects have fields made from other rows, such as an event's
# attendanceIds. A trigger per pair of tables touches the object when such a
# row changes (migration 058). Without it, clients that catch up keep the old
# field. The histories of pull_property_spec.rb rarely make the one change that
# shows a missing trigger, as many of these fields only say whether there is
# any such row.
RSpec.describe "Objects with fields made from other rows" do
  let(:workspace) { TestFactories.workspace }
  let(:person) { TestFactories.user }
  let(:event) { TestFactories.event(workspace: workspace, user: person) }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: person, role: "owner")
  end

  # The block makes what has to be there first, and returns the changes that
  # clients need this trigger for
  def self.trigger(name, &changes)
    it "[SYNC-G-315] reach clients that catch up, by #{name}", trigger: name do
      expect(instance_exec(&changes).map { |change| catches_up?(&change) }).to all(be(true))
    end

    it "would stay outdated without #{name}" do
      steps = instance_exec(&changes)
      DB.run("ALTER TABLE #{name.split("_touch_").first} DISABLE TRIGGER #{name}")
      expect(steps.map { |change| catches_up?(&change) }).to all(be(false))
    end
  end

  def add_and_delete(table)
    row = nil
    [-> { row = yield }, -> { delete(table, row) }]
  end

  def update(table, row, values)
    DB[table].where(id: row[:id]).update(values)
  end

  def delete(table, row)
    DB[table].where(id: row[:id]).delete
  end

  def pull(cursor)
    Sync::Pull.call(
      scope: "workspace:#{workspace[:id]}", cursor: cursor, user_id: person[:id], client_id: nil, verify: false, now: Time.now
    ).value!
  end

  def keyed(objects)
    objects.to_h { |object| [object[:id], object] }
  end

  # Whether a client from before the change gets what a reset loads after it
  def catches_up?
    before = pull(nil)
    yield
    message = pull(before[:to])
    deleted = message[:deleted].map { |deletion| deletion[:id] }
    keyed(before[:objects]).merge(keyed(message[:objects])).except(*deleted) == keyed(pull(nil)[:objects])
  end

  trigger "attendances_touch_attendances" do
    guest = TestFactories.guest(workspace: workspace, created_by: person)
    TestFactories.attendance(event: event, user: person)
    row = nil
    [
      -> { row = TestFactories.attendance(event: event, guest: guest, host: person) },
      -> { update(:attendances, row, status: "declined") },
      -> { update(:attendances, row, status: "going") },
      -> { delete(:attendances, row) }
    ]
  end

  trigger "attendances_touch_events" do
    event
    add_and_delete(:attendances) { TestFactories.attendance(event: event, user: person) }
  end

  trigger "attendances_touch_guests" do
    event
    guest = TestFactories.guest(workspace: workspace, created_by: person)
    add_and_delete(:attendances) { TestFactories.attendance(event: event, guest: guest, host: person) }
  end

  trigger "chore_assignments_touch_chores" do
    chore = TestFactories.chore(chore_roster: TestFactories.chore_roster(event: event, user: person))
    add_and_delete(:chore_assignments) { TestFactories.chore_assignment(chore: chore, user: person) }
  end

  trigger "chores_touch_chore_rosters" do
    roster = TestFactories.chore_roster(event: event, user: person)
    add_and_delete(:chores) { TestFactories.chore(chore_roster: roster) }
  end

  trigger "date_polls_touch_events" do
    event
    add_and_delete(:date_polls) { TestFactories.date_poll(event: event) }
  end

  trigger "date_ranges_touch_date_polls" do
    poll = TestFactories.date_poll(event: event)
    add_and_delete(:date_ranges) { TestFactories.date_range(date_poll: poll) }
  end

  trigger "expense_participants_touch_expenses" do
    expense = TestFactories.expense(event: event, user: person)
    add_and_delete(:expense_participants) { TestFactories.expense_participant(expense: expense, user: person) }
  end

  trigger "expenses_touch_attendances" do
    TestFactories.attendance(event: event, user: person)
    add_and_delete(:expenses) { TestFactories.expense(event: event, user: person) }
  end

  trigger "expenses_touch_events" do
    event
    add_and_delete(:expenses) { TestFactories.expense(event: event, user: person) }
  end

  trigger "settlement_transfers_touch_settlements" do
    settlement = TestFactories.settlement(event: event, user: person)
    add_and_delete(:settlement_transfers) { TestFactories.settlement_transfer(settlement: settlement, from_user: person) }
  end

  trigger "settlements_touch_events" do
    event
    add_and_delete(:settlements) { TestFactories.settlement(event: event, user: person) }
  end

  trigger "settlements_touch_settlement_transfers" do
    settlement = TestFactories.settlement(event: event, user: person)
    TestFactories.settlement_transfer(settlement: settlement, from_user: person, paid_at: Time.now)
    add_and_delete(:settlements) { TestFactories.settlement(event: event, user: person, previous: settlement) }
  end

  trigger "settlements_touch_settlements" do
    settlement = TestFactories.settlement(event: event, user: person)
    add_and_delete(:settlements) { TestFactories.settlement(event: event, user: person, previous: settlement) }
  end

  trigger "users_touch_workspace_memberships" do
    [-> { update(:users, person, name: "Another name") }]
  end

  trigger "workspace_memberships_touch_workspaces" do
    other = TestFactories.user
    add_and_delete(:workspace_memberships) { TestFactories.workspace_membership(workspace: workspace, user: other) }
  end

  it "have all their triggers covered here" do
    names = DB[:pg_trigger].where(Sequel.like(:tgname, '%\_touch\_%')).select_map(Sequel.cast(:tgname, String))
    expect(self.class.examples.filter_map { |example| example.metadata[:trigger] }).to match_array(names)
  end
end
