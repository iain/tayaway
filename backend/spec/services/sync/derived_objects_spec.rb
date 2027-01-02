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
    # The change log is written when a transaction commits, which an example never does
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: person, role: "owner")
    # Before any change, so that making it isn't part of one
    event
  end

  # The block makes the rows that have to be there, and returns a list of
  # lambdas. Each makes one change that clients only see because of the trigger.
  def self.it_needs_trigger(name, &setup)
    it "[SYNC-G-315] are up to date after a catch-up, with #{name}", trigger: name do
      changes = instance_exec(&setup)
      expect(changes.map { |change| catches_up?(&change) }).to all(be(true))
    end

    it "are outdated after a catch-up, without #{name}" do
      changes = instance_exec(&setup)
      DB.run("ALTER TABLE #{name.split("_touch_").first} DISABLE TRIGGER #{name}")
      expect(changes.map { |change| catches_up?(&change) }).to all(be(false))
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

  def by_id(objects)
    objects.to_h { |object| [object[:id], object] }
  end

  # Clients only take a version that is strictly newer
  def newest(old, new)
    if new[:updatedAt] > old[:updatedAt]
      new
    else
      old
    end
  end

  # Whether a client from before the change gets what a reset loads after it
  def catches_up?
    before = pull(nil)
    yield
    catch_up = pull(before[:to])
    deleted_ids = catch_up[:deleted].map { |deletion| deletion[:id] }
    caught_up = by_id(before[:objects]).merge(by_id(catch_up[:objects])) { |_id, old, new| newest(old, new) }.except(*deleted_ids)
    reset = by_id(pull(nil)[:objects])
    caught_up == reset
  end

  it_needs_trigger "attendances_touch_attendances" do
    guest = TestFactories.guest(workspace: workspace, created_by: person)
    other_host = TestFactories.user
    TestFactories.attendance(event: event, user: person)
    TestFactories.attendance(event: event, user: other_host)
    row = nil
    [
      -> { row = TestFactories.attendance(event: event, guest: guest, host: person) },
      -> { update(:attendances, row, status: "declined") },
      -> { update(:attendances, row, status: "going") },
      -> { update(:attendances, row, host_user_id: other_host[:id]) },
      -> { delete(:attendances, row) }
    ]
  end

  it_needs_trigger "attendances_touch_events" do
    add_and_delete(:attendances) { TestFactories.attendance(event: event, user: person) }
  end

  it_needs_trigger "attendances_touch_guests" do
    guest = TestFactories.guest(workspace: workspace, created_by: person)
    add_and_delete(:attendances) { TestFactories.attendance(event: event, guest: guest, host: person) }
  end

  it_needs_trigger "chore_assignments_touch_chores" do
    chore = TestFactories.chore(chore_roster: TestFactories.chore_roster(event: event, user: person))
    add_and_delete(:chore_assignments) { TestFactories.chore_assignment(chore: chore, user: person) }
  end

  it_needs_trigger "chores_touch_chore_rosters" do
    roster = TestFactories.chore_roster(event: event, user: person)
    add_and_delete(:chores) { TestFactories.chore(chore_roster: roster) }
  end

  it_needs_trigger "date_polls_touch_events" do
    add_and_delete(:date_polls) { TestFactories.date_poll(event: event) }
  end

  it_needs_trigger "date_ranges_touch_date_polls" do
    poll = TestFactories.date_poll(event: event)
    add_and_delete(:date_ranges) { TestFactories.date_range(date_poll: poll) }
  end

  it_needs_trigger "expense_participants_touch_expenses" do
    expense = TestFactories.expense(event: event, user: person)
    add_and_delete(:expense_participants) { TestFactories.expense_participant(expense: expense, user: person) }
  end

  it_needs_trigger "expenses_touch_attendances" do
    TestFactories.attendance(event: event, user: person)
    add_and_delete(:expenses) { TestFactories.expense(event: event, user: person) }
  end

  it_needs_trigger "expenses_touch_events" do
    add_and_delete(:expenses) { TestFactories.expense(event: event, user: person) }
  end

  it_needs_trigger "settlement_transfers_touch_settlements" do
    settlement = TestFactories.settlement(event: event, user: person)
    add_and_delete(:settlement_transfers) { TestFactories.settlement_transfer(settlement: settlement, from_user: person) }
  end

  it_needs_trigger "settlements_touch_events" do
    add_and_delete(:settlements) { TestFactories.settlement(event: event, user: person) }
  end

  it_needs_trigger "settlements_touch_settlement_transfers" do
    settlement = TestFactories.settlement(event: event, user: person)
    TestFactories.settlement_transfer(settlement: settlement, from_user: person, paid_at: Time.now)
    add_and_delete(:settlements) { TestFactories.settlement(event: event, user: person, previous: settlement) }
  end

  it_needs_trigger "settlements_touch_settlements" do
    settlement = TestFactories.settlement(event: event, user: person)
    add_and_delete(:settlements) { TestFactories.settlement(event: event, user: person, previous: settlement) }
  end

  it_needs_trigger "users_touch_workspace_memberships" do
    [-> { update(:users, person, name: "Another name") }]
  end

  it_needs_trigger "workspace_memberships_touch_workspaces" do
    other = TestFactories.user
    add_and_delete(:workspace_memberships) { TestFactories.workspace_membership(workspace: workspace, user: other) }
  end

  it "have a case here for every trigger" do
    names = DB[:pg_trigger].where(Sequel.like(:tgname, '%\_touch\_%')).select_map(Sequel.cast(:tgname, String))
    expect(self.class.examples.filter_map { |example| example.metadata[:trigger] }).to match_array(names)
  end
end
