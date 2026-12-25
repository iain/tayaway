# frozen_string_literal: true

require "spec_helper"

RSpec.describe Events::Delete do
  let(:workspace) { TestFactories.workspace }

  it "returns failure when user is not the owner" do
    owner = TestFactories.user
    other_user = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: owner)
    other_membership_row = TestFactories.workspace_membership(workspace: workspace, user: other_user)
    event = TestFactories.event(workspace: workspace, user: owner)
    membership = WorkspaceMembership.find(other_membership_row[:id])

    result = described_class.call(event_id: event[:id], membership: membership)

    expect(result.failure?).to be true
    expect(result.failure.reason).to eq("not_owner")
    expect(DB[:events].where(id: event[:id]).count).to eq(1)
  end

  it "[SYNC-G-506] keeps an event that someone is adding an expense to", :committed do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    event = TestFactories.event(workspace: workspace, user: user)
    TestFactories.attendance(event: event, user: user)
    results = {}
    interleaving = SyncInterleaving.new(
      add: lambda do |writer|
        DB.transaction do
          results[:add] = Expenses::Create.call(
            event_id: event[:id], membership: membership, user_id: user[:id], workspace_id: workspace[:id],
            description: "Firewood", amount: 12.0, start_date: "2026-08-01", end_date: "2026-08-01"
          )
          writer.pause
        end
      end,
      delete: lambda do |_writer|
        results[:delete] = described_class.call(event_id: event[:id], membership: membership)
      end
    )

    interleaving.advance(:add)
    interleaving.advance(:delete)
    interleaving.finish

    expect(results[:add].success?).to be true
    expect(results[:delete].failure&.reason).to eq("has_expenses")
    expect(DB[:expenses].select_map(:description)).to eq(["Firewood"])
  end

  it "returns failure when event has expenses" do
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    event = TestFactories.event(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    now = Time.now
    DB[:expenses].insert(
      id: SecureRandom.uuid, event_id: event[:id], user_id: user[:id],
      description: "Test", amount: 10.0, start_date: Date.today, end_date: Date.today,
      created_at: now, updated_at: now
    )

    result = described_class.call(event_id: event[:id], membership: membership)

    expect(result.failure?).to be true
    expect(result.failure.reason).to eq("has_expenses")
    expect(DB[:events].where(id: event[:id]).count).to eq(1)
  end

  it "deletes event when user is owner" do
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    event = TestFactories.event(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])

    result = described_class.call(event_id: event[:id], membership: membership)

    expect(result.success?).to be true
    expect(result.value![:deleted]).to eq([{ objectType: "event", id: event[:id] }])
    expect(DB[:events].where(id: event[:id]).count).to eq(0)
  end

  it "tells everyone going who deleted it, except the one who did" do
    owner = TestFactories.user
    admin = TestFactories.user(name: "Ada")
    TestFactories.workspace_membership(workspace: workspace, user: owner)
    admin_membership = TestFactories.workspace_membership(workspace: workspace, user: admin, role: "admin")
    event = TestFactories.event(workspace: workspace, user: owner)
    [owner, admin].each { |user| TestFactories.attendance(event: event, user: user) }

    described_class.call(event_id: event[:id], membership: WorkspaceMembership.find(admin_membership[:id]))

    notices = DB[:notifications].where(kind: "event_canceled").all
    expect(notices.map { |notice| notice[:user_id] }).to eq([owner[:id]])
    expect(notices.first[:data]["body"]).to eq("Ada deleted the event.")
  end

  it "logs info when event is deleted" do
    user = TestFactories.user
    membership_row = TestFactories.workspace_membership(workspace: workspace, user: user)
    event = TestFactories.event(workspace: workspace, user: user)
    membership = WorkspaceMembership.find(membership_row[:id])
    logged_messages = []
    allow(APP_LOGGER).to receive(:info) do |&block|
      logged_messages << block.call if block
    end

    described_class.call(event_id: event[:id], membership: membership)

    expect(logged_messages).to include(a_string_including("[Events::Delete]"))
  end
end
