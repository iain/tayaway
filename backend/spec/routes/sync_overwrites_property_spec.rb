# frozen_string_literal: true

require "spec_helper"

# Three members rename one event from their own devices, each device
# sending the name as it last saw it (Sync-Base), or no base at all, as a
# build from before bases did. Devices sync at random, send a rename again
# when its answer was lost, and members leave and come back. Whoever set
# the current name through an update with a base hears that it was
# replaced, with their value, exactly when someone who hadn't seen it
# replaces it while they are still a member (SYNC-G-504).
RSpec.describe "Overwrite notices over generated histories" do
  def app = Rack::Lint.new(super)

  def members = 3

  def step
    member = Pbt.nat(max: members - 1)
    Pbt.one_of(
      Pbt.tuple(Pbt.constant(:rename), member, Pbt.nat(max: 2), Pbt.boolean),
      Pbt.tuple(Pbt.constant(:sync), member),
      Pbt.tuple(Pbt.constant(:resend), member),
      Pbt.tuple(Pbt.constant(:leave_or_rejoin), member)
    )
  end

  def new_world
    workspace = TestFactories.workspace
    users = Array.new(members) { TestFactories.user }
    users.each { |user| TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin") }
    event = TestFactories.event(workspace: workspace, user: users.first)
    { workspace: workspace, event: event, users: users,
      sessions: users.map { |user| TestFactories.session(user: user) },
      clients: Array.new(members) { SecureRandom.uuid }, mutations: Array.new(members, 0), last: Array.new(members) }
  end

  def event_name(world)
    DB[:events].where(id: world[:event][:id]).get(:name)
  end

  def rename(world, member, name, seen)
    world[:mutations][member] += 1
    send_rename(world, member, name, seen, world[:mutations][member])
  end

  # The same request again, as a device sends it when its answer was lost
  def resend(world, member)
    name, seen, mutation, status = world[:last][member]
    expect(send_rename(world, member, name, seen, mutation)).to eq(status)
  end

  def send_rename(world, member, name, seen, mutation)
    headers = { "HTTP_COOKIE" => "session_token=#{world[:sessions][member][:token]}",
                "HTTP_X_CSRF_PROTECTION" => "1", "CONTENT_TYPE" => "application/json",
                "HTTP_X_CLIENT_VERSION" => "3", "HTTP_SYNC_CLIENT_ID" => world[:clients][member],
                "HTTP_SYNC_MUTATION_ID" => mutation.to_s }
    if seen
      base = { objectType: "event", objectId: world[:event][:id], values: { name: seen } }
      headers["HTTP_SYNC_BASE"] = URI.encode_www_form_component(base.to_json)
    end
    put "/api/events/#{world[:event][:id]}", { name: name }.to_json, headers
    world[:last][member] = [name, seen, mutation, last_response.status]
    last_response.status
  end

  def leave_or_rejoin(world, member)
    memberships = DB[:workspace_memberships].where(workspace_id: world[:workspace][:id],
                                                   user_id: world[:users][member][:id]
                                                  )
    if memberships.empty?
      TestFactories.workspace_membership(workspace: world[:workspace], user: world[:users][member], role: "admin")
    else
      memberships.delete
    end
  end

  def notices(world)
    DB[:notifications].where(workspace_id: world[:workspace][:id], kind: "change_overwritten")
                      .all.map { |notice| [world[:users].index { |user| user[:id] == notice[:user_id] }, notice[:data]["body"]] }
  end

  # A field remembers the last member to set it through an update with a
  # base, and the value they set; one who set it without a base leaves that
  # alone, so a value set back by them still counts as the remembered
  # member's (findings.md, late findings)
  def expect_rename(model, member, name, seen)
    before = model[:name]
    author = model[:author]
    if name != before && seen && seen != before && author && author[:value] == before &&
       author[:member] != member && model[:members].include?(author[:member])
      model[:notices] << [author[:member], "Your name was “#{before}”."]
    end
    if name != before && seen
      model[:author] = { member: member, value: name }
    end
    model[:name] = name
    model[:seen][member] = name
  end

  it "[SYNC-G-504 property] tells whoever set a name with a base, with their value, exactly when someone who hadn't seen it replaces it" do
    SyncProperty.assert(Pbt.array(step, max: 15)) do |steps|
      world = new_world
      initial = event_name(world)
      model = { name: initial, author: nil, seen: Array.new(members, initial),
                members: (0...members).to_a, notices: [] }

      steps.each do |step|
        action, member = step
        if action == :rename
          name = "Name #{step[2]}"
          seen = nil
          if step[3]
            seen = model[:seen][member]
          end
          status = rename(world, member, name, seen)
          if model[:members].include?(member)
            expect(status).to eq(200)
            expect_rename(model, member, name, seen)
          else
            expect(status).to eq(403)
          end
        elsif action == :sync
          model[:seen][member] = model[:name]
        elsif action == :resend
          if world[:last][member]
            resend(world, member)
          end
        elsif model[:members].include?(member)
          leave_or_rejoin(world, member)
          model[:members].delete(member)
        else
          leave_or_rejoin(world, member)
          model[:members] << member
        end
      end

      expect(notices(world).sort).to eq(model[:notices].sort)
    end
  end
end
