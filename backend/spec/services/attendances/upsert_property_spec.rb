# frozen_string_literal: true

require "spec_helper"

# Three devices send RSVPs for the same event at once: members going or
# declining, their guests going or declining, a guest moved to the other
# host. Each upsert pauses with its checks done and its write to come, and
# the generated order decides who runs next. However they interleave, no
# guest goes while their host declines (SYNC-G-506).
RSpec.describe Attendances::Upsert, :committed do
  def operation
    Pbt.one_of(
      Pbt.tuple(Pbt.constant(:member), Pbt.nat(max: 1), Pbt.constant_from(*described_class::STATUSES)),
      Pbt.tuple(Pbt.constant(:guest), Pbt.nat(max: 1), Pbt.constant_from(*described_class::STATUSES), Pbt.nat(max: 1), Pbt.boolean)
    )
  end

  # Two going members, each hosting a going guest
  def new_world
    workspace = TestFactories.workspace
    event = TestFactories.event(workspace: workspace, user: TestFactories.user)
    DB[:events].where(id: event[:id]).update(start_date: Date.today, end_date: Date.today + 3)
    hosts = Array.new(2) do
      user = TestFactories.user
      membership = TestFactories.workspace_membership(workspace: workspace, user: user)
      TestFactories.attendance(event: event, user: user, status: "going")
      { user: user, membership: WorkspaceMembership.find(membership[:id]) }
    end
    guests = hosts.map do |host|
      guest = TestFactories.guest(workspace: workspace, created_by: host[:user])
      TestFactories.attendance(event: event, guest: guest, host: host[:user], status: "going")
      guest
    end
    { event: event, hosts: hosts, guests: guests }
  end

  # A member answers for themselves; a guest's answer comes from the host
  # it names, who takes the guest over when `move` is set
  def upsert(world, operation)
    if operation[0] == :member
      host = world[:hosts][operation[1]]
      described_class.call(event_id: world[:event][:id], membership: host[:membership], attendance_id: nil,
                           status: operation[2], user_id: host[:user][:id], guest_id: nil, guest: nil,
                           days: nil, host_user_id: nil
      )
    else
      host = world[:hosts][operation[3]]
      host_user_id = nil
      if operation[4]
        host_user_id = host[:user][:id]
      end
      described_class.call(event_id: world[:event][:id], membership: host[:membership], attendance_id: nil,
                           status: operation[2], user_id: nil, guest_id: world[:guests][operation[1]][:id],
                           guest: nil, days: nil, host_user_id: host_user_id
      )
    end
  end

  def device(world, operations)
    lambda do |writer|
      Thread.current[:writer] = writer
      operations.each { |operation| upsert(world, operation) }
    end
  end

  def hosts_of_going_guests(event)
    DB[:attendances].where(event_id: event[:id], status: "going").exclude(guest_id: nil).select_map(:host_user_id)
  end

  def declining_members(event)
    DB[:attendances].where(event_id: event[:id], status: "declined").exclude(user_id: nil).select_map(:user_id)
  end

  it "[SYNC-G-506 property] [SYNC-G-505 property] never lets a guest go while their host declines, however three devices' RSVPs interleave" do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    allow(described_class).to receive(:upsert_attendance).and_wrap_original do |original, *args|
      Thread.current[:writer].pause
      original.call(*args)
    end
    operations = Pbt.array(operation, max: 4)
    order = Pbt.array(Pbt.constant_from(:first, :second, :third), max: 12)
    SyncProperty.assert(Pbt.tuple(operations, operations, operations, order), num_runs: 40, committed: true) do |first, second, third, order|
      world = new_world
      interleaving = SyncInterleaving.new(first: device(world, first), second: device(world, second), third: device(world, third))
      order.each { |device| interleaving.advance(device) }
      interleaving.finish

      expect(hosts_of_going_guests(world[:event]) & declining_members(world[:event])).to eq([])
    end
  end
end
