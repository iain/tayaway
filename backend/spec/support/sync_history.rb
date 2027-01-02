# frozen_string_literal: true

require "pbt"

# Generated histories of writes to every synced type, for server-side sync
# properties (doc/sync/test-framework.md). The types come from
# ObjectRegistry, so a new type fails every property until WAYS says how to
# make one, instead of being left out of them.
#
# A step names its type and picks its row, or its new row's way of being
# made, parent and author, by index among those that exist when it runs.
# Shrinking can then drop any step without changing what the others mean. A
# step with nothing to pick, or one the schema refuses (a second vote by the
# same person, say), does nothing.
class SyncHistory
  # registry key => the ways to make a row: [registry key of its parent,
  # method that makes it from the parent and a member]
  WAYS = {
    "workspace" => [],
    "member" => [%w[workspace make_member]],
    "event" => [%w[workspace make_event]],
    "date_poll" => [%w[event make_date_poll]],
    "date_range" => [%w[date_poll make_date_range]],
    "vote" => [%w[date_range make_vote]],
    "attendance" => [%w[event make_attendance], %w[guest make_guest_attendance]],
    "guest" => [%w[workspace make_guest]],
    "task_list" => [%w[workspace make_task_list]],
    "task_item" => [%w[task_list make_task_item]],
    "expense" => [%w[event make_expense]],
    "expense_participant" => [%w[expense make_expense_participant]],
    "settlement" => [%w[event make_settlement], %w[settlement make_next_settlement]],
    "settlement_transfer" => [%w[settlement make_settlement_transfer], %w[settlement make_paid_settlement_transfer]],
    "chore_roster" => [%w[event make_chore_roster]],
    "chore" => [%w[chore_roster make_chore]],
    "chore_assignment" => [%w[chore make_chore_assignment]],
    "workspace_invite" => [%w[workspace make_workspace_invite]],
    "notification" => [%w[workspace make_notification]],
    "task_alert" => [%w[task_item make_task_alert]]
  }.freeze

  # registry key => the method that takes a row out of its scope, for every
  # type whose model says with `synced?` that its state can
  LEAVES = {
    "workspace_invite" => :accept_invite
  }.freeze

  class << self
    # maintenance: also compact the log and rotate epochs, which make some
    # earlier cursors reset
    def steps(max: 15, maintenance: false)
      Pbt.array(step(maintenance: maintenance), max: max)
    end

    def step(maintenance: false)
      if maintenance
        Pbt.one_of(write, Pbt.tuple(Pbt.constant(:client_syncs)), self.maintenance)
      else
        Pbt.one_of(write, Pbt.tuple(Pbt.constant(:client_syncs)))
      end
    end

    # :full_sync_due is the property's to act on: it moves the clock pulls
    # are made at past every cursor's periodic full sync
    def maintenance
      Pbt.one_of(
        Pbt.tuple(Pbt.constant(:compact)),
        Pbt.tuple(Pbt.constant(:rotate_epoch), Pbt.constant_from(:workspace, :user)),
        Pbt.tuple(Pbt.constant(:full_sync_due))
      )
    end

    def write
      keys = ObjectRegistry::TYPES.map(&:key)
      Pbt.one_of(
        Pbt.tuple(Pbt.constant(:create), Pbt.constant_from(*keys), Pbt.nat(max: 3), Pbt.nat(max: 20), Pbt.nat(max: 20)),
        Pbt.tuple(Pbt.constant(:update), Pbt.constant_from(*keys), Pbt.nat(max: 20)),
        Pbt.tuple(Pbt.constant(:delete), Pbt.constant_from(*keys), Pbt.nat(max: 20)),
        Pbt.tuple(Pbt.constant(:leave_scope), Pbt.constant_from(*LEAVES.keys), Pbt.nat(max: 20)),
        Pbt.tuple(Pbt.constant(:rename_person), Pbt.nat(max: 20))
      )
    end

    def ways(key)
      WAYS.fetch(key) { raise KeyError, "SyncHistory doesn't know how to make a #{key}: add it to SyncHistory::WAYS" }
    end
  end

  # viewer: the member whose sync is checked; histories never remove them
  def initialize(workspace:, viewer:)
    @workspace = workspace
    @viewer = viewer
  end

  # Makes a row every way WAYS knows, twice over so the second pass finds the
  # parents the first made later, so every derived field is one step from
  # changing. Each row has the next author: rows by one person mask each
  # other's derived fields (an expense hides a host's going guests).
  def seed
    made = 0
    2.times do
      WAYS.each do |key, ways|
        ways.each_index do |way_index|
          create(key, way_index, 0, made)
          made += 1
        end
      end
    end
  end

  # Runs a write step; steps that aren't writes, like :client_syncs, are the
  # property's to act on
  def run(step)
    action = step[0]
    if action == :create
      create(step[1], step[2], step[3], step[4])
    elsif action == :update
      update(step[1], step[2])
    elsif action == :delete
      delete(step[1], step[2])
    elsif action == :leave_scope
      leave_scope(step[1], step[2])
    elsif action == :rename_person
      rename_person(step[1])
    elsif action == :compact
      compact
    elsif action == :rotate_epoch
      rotate_epoch(step[1])
    end
  end

  private

  def create(key, way_index, parent_index, person_index)
    parent_key, maker = pick(self.class.ways(key), way_index)
    parent = parent_key && pick(rows(parent_key).all, parent_index)
    if parent
      attempt { send(maker, parent, person(person_index)) }
    end
  end

  # Moves updated_at forward, so the change shows in what clients receive
  def update(key, index)
    row = pick(rows(key).all, index)
    if row
      later = Sequel.function(:coalesce, :updated_at, Sequel::CURRENT_TIMESTAMP) + Sequel.lit("interval '1 second'")
      DB[table(key)].where(id: row[:id]).update(updated_at: later)
    end
  end

  def delete(key, index)
    row = pick(rows(key).all, index)
    if row && key != "workspace"
      attempt { DB[table(key)].where(id: row[:id]).delete }
    end
  end

  def leave_scope(key, index)
    model = ObjectRegistry::BY_KEY.fetch(key).model_class
    row = pick(rows(key).all.select { |candidate| model.synced?(model.find(candidate[:id])) }, index)
    if row
      send(LEAVES.fetch(key), row)
    end
  end

  # The row keeps only a digest of its token, so the invite gets a new one.
  # A concurrent history may accept it first, which leaves this one gone.
  def accept_invite(invite)
    token = SecureRandom.hex(32)
    DB[:workspace_invites].where(id: invite[:id]).update(token: Auth::Token.digest(token))
    result = Invites::Accept.call(token_jwt: Auth::Token.encode_invite(token: token, email: invite[:email]))
    if result.failure? && result.failure.code != :gone
      raise "Accepting an invite failed: #{result.failure.message}"
    end
  end

  # users has no sync trigger: its writers touch the memberships themselves,
  # so a rename goes through the service that does
  def rename_person(index)
    user_id = person(index)[:id].to_s
    Users::UpdateProfile.call(user_id: user_id, current_user_id: user_id, name: "Renamed #{index}").value!
  end

  # As the nightly job runs it once every entry so far is past its
  # retention, so every deletion and superseded confirmation goes and the
  # horizons move past them
  def compact
    Sync::CompactChangeLog.call(now: Time.now + Sync::CompactChangeLog::RETENTION + 1)
  end

  def rotate_epoch(target)
    if target == :workspace
      Sync::ForceReset.workspace(@workspace[:id])
    else
      Sync::ForceReset.user(@viewer[:id])
    end
  end

  # A write the schema refuses does nothing; any other error still fails
  def attempt(&)
    DB.transaction(savepoint: true, &)
  rescue Sequel::ConstraintViolation
    nil
  rescue Sequel::DatabaseError => e
    if e.cause.is_a?(PG::RestrictViolation)
      nil
    else
      raise
    end
  end

  def table(key)
    ObjectRegistry::BY_KEY.fetch(key).model_class.table_name
  end

  def rows(key)
    dataset = if key == "workspace"
                DB[:workspaces].where(id: @workspace[:id])
              elsif key == "member"
                DB[:workspace_memberships].where(workspace_id: @workspace[:id]).exclude(user_id: @viewer[:id])
              else
                DB[table(key)].where(workspace_id: @workspace[:id])
              end
    dataset.order(:id)
  end

  def pick(choices, index)
    if choices.any?
      choices[index % choices.size]
    end
  end

  def person(index)
    user_ids = DB[:workspace_memberships].where(workspace_id: @workspace[:id]).order(:user_id).select_map(:user_id)
    { id: user_ids[index % user_ids.size] }
  end

  def make_member(workspace, _person)
    TestFactories.workspace_membership(workspace: workspace, user: TestFactories.user)
  end

  def make_event(workspace, person)
    TestFactories.event(workspace: workspace, user: person)
  end

  def make_date_poll(event, _person)
    TestFactories.date_poll(event: event)
  end

  def make_date_range(poll, _person)
    TestFactories.date_range(date_poll: poll)
  end

  def make_vote(range, person)
    TestFactories.vote(date_range: range, user: person)
  end

  def make_attendance(event, person)
    TestFactories.attendance(event: event, user: person)
  end

  # Brings a guest to the first event, hosted by the member
  def make_guest_attendance(guest, person)
    event = rows("event").first
    if event
      TestFactories.attendance(event: event, guest: guest, host: person)
    end
  end

  def make_guest(workspace, person)
    TestFactories.guest(workspace: workspace, created_by: person)
  end

  def make_task_list(workspace, person)
    TestFactories.task_list(workspace: workspace, user: person)
  end

  def make_task_item(list, person)
    TestFactories.task_item(task_list: list, user: person)
  end

  def make_expense(event, person)
    TestFactories.expense(event: event, user: person)
  end

  def make_expense_participant(expense, person)
    TestFactories.expense_participant(expense: expense, user: person)
  end

  def make_settlement(event, person)
    TestFactories.settlement(event: event, user: person)
  end

  def make_next_settlement(previous, person)
    TestFactories.settlement(event: { id: previous[:event_id] }, user: person, previous: previous)
  end

  def make_settlement_transfer(settlement, person)
    TestFactories.settlement_transfer(settlement: settlement, from_user: person)
  end

  # A paid transfer is locked once a later settlement follows its own
  def make_paid_settlement_transfer(settlement, person)
    TestFactories.settlement_transfer(settlement: settlement, from_user: person, paid_at: Time.now)
  end

  def make_chore_roster(event, person)
    TestFactories.chore_roster(event: event, user: person)
  end

  def make_chore(roster, _person)
    TestFactories.chore(chore_roster: roster)
  end

  def make_chore_assignment(chore, person)
    TestFactories.chore_assignment(chore: chore, user: person)
  end

  def make_workspace_invite(workspace, person)
    TestFactories.workspace_invite(workspace: workspace, invited_by: person)
  end

  def make_notification(workspace, person)
    TestFactories.notification(user: person, workspace: workspace)
  end

  def make_task_alert(task_item, person)
    TestFactories.task_alert(task_item: task_item, user: person)
  end
end

# Pbt.assert, rolling each run back to its own savepoint (pbt has no per-run
# hook) unless the example commits (`committed: true`, for
# SyncInterleaving), where each run makes its own workspace instead.
# What is slow to make can be made before the runs: the savepoint restores the
# database, though not what Ruby objects hold.
# PBT_SEED=<seed> replays the seed a failure printed. A mutation run, which
# runs the property once per mutant, makes a tenth of the runs.
module SyncProperty
  class << self
    def assert(arbitrary, num_runs: 100, committed: false)
      options = { num_runs: runs(num_runs) }
      options[:seed] = Integer(ENV.fetch("PBT_SEED")) if ENV.key?("PBT_SEED")
      Pbt.assert(**options) do
        Pbt.property(arbitrary) do |value|
          if committed
            yield value
          else
            DB.transaction(savepoint: true, rollback: :always) { yield value }
          end
        end
      end
    end

    private

    def runs(num_runs)
      if ENV.key?("MUTATION_RUN")
        [num_runs / 10, 5].max
      else
        num_runs
      end
    end
  end
end
