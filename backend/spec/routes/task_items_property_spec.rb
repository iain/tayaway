# frozen_string_literal: true

require "spec_helper"

# Three members' devices add items to two lists and move items between them
# and within them, each sending the list it last saw an item in. A device
# may lose a response and send the same mutation again, and may catch up
# with the server between steps. Each service pauses with its checks done
# and its write to come, and the generated order decides who runs next.
# However they interleave, every addition survives (SYNC-G-503) and every
# item stays in one list at a position set together with that list
# (SYNC-G-507).
RSpec.describe "Task items over generated concurrent histories", :committed do
  def app = Rack::Lint.new(super)

  def devices = %i[first second third]

  def step
    Pbt.one_of(
      Pbt.tuple(Pbt.constant(:add), Pbt.nat(max: 1)),
      Pbt.tuple(Pbt.constant(:move), Pbt.nat(max: 3), Pbt.nat(max: 1), Pbt.nat(max: 3)),
      Pbt.tuple(Pbt.constant(:resend)),
      Pbt.tuple(Pbt.constant(:catch_up))
    )
  end

  # Two lists, the first holding one item every device has seen
  def new_world
    workspace = TestFactories.workspace
    users = Array.new(devices.size) { TestFactories.user }
    users.each { |user| TestFactories.workspace_membership(workspace: workspace, user: user, role: "member") }
    lists = Array.new(2) { TestFactories.task_list(workspace: workspace, user: users.first)[:id] }
    item = TestFactories.task_item(task_list: { id: lists.first }, user: users.first, position: 1.0)[:id]
    scope = "workspace:#{workspace[:id]}"
    { lists: lists, added: [], placements: { item => [[lists.first, 1.0]] }, failures: [], scope: scope,
      devices: devices.zip(users).to_h do |name, user|
        [name, { user: user, session: TestFactories.session(user: user)[:token], client: SecureRandom.uuid,
                 mutation: 0, last: nil, seen: { item => lists.first }, cursor: pull(scope, nil, user)[:to] }]
      end }
  end

  def pull(scope, cursor, user)
    Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value!
  end

  # The task items a device holds once it has caught up from where it started
  def caught_up(world, device)
    pull(world[:scope], device[:cursor], device[:user])[:objects]
      .select { |object| object[:objectType] == "taskItem" }
      .to_h { |object| [object[:id], [object[:taskListId], object[:position]]] }
  end

  def send_request(device, request)
    env = { "HTTP_COOKIE" => "session_token=#{device[:session]}", "HTTP_X_CSRF_PROTECTION" => "1",
            "CONTENT_TYPE" => "application/json", "HTTP_X_CLIENT_VERSION" => "3",
            "HTTP_SYNC_CLIENT_ID" => device[:client], "HTTP_SYNC_MUTATION_ID" => request[:mutation].to_s,
            input: request[:body].to_json }
    Rack::MockRequest.new(app).request(request[:method], request[:path], env)
  end

  def task_item_in(response)
    JSON.parse(response.body).fetch("objects").find { |object| object["objectType"] == "taskItem" }
  end

  def add(world, device, list)
    item = SecureRandom.uuid
    world[:added] << item
    device[:mutation] += 1
    device[:last] = { method: "POST", path: "/api/task-lists/#{list}/items", mutation: device[:mutation],
                      body: { id: item, content: "Item #{world[:added].size}" } }
    response = send_request(device, device[:last])
    if response.status == 201
      device[:seen][item] = list
      world[:placements][item] = [[list, task_item_in(response)["position"]]]
    else
      world[:failures] << [:add, response.status, response.body]
    end
    device[:last][:status] = response.status
  end

  # Within its list a move sends only the position, as the client does
  def move(world, device, item, list, position)
    from = device[:seen][item]
    body = { position: position }
    if list != from
      body[:task_list_id] = list
    end
    device[:mutation] += 1
    device[:last] = { method: "PUT", path: "/api/task-lists/#{from}/items/#{item}", mutation: device[:mutation],
                      body: body }
    response = send_request(device, device[:last])
    if response.status == 200
      device[:seen][item] = list
      world[:placements][item] << [list, position]
    elsif response.status != 400
      world[:failures] << [:move, response.status, response.body]
    end
    device[:last][:status] = response.status
  end

  def resend(world, device)
    response = send_request(device, device[:last])
    if response.status != device[:last][:status]
      world[:failures] << [:resend, device[:last][:status], response.status]
    end
  end

  def run_step(world, device, step)
    action = step[0]
    if action == :add
      add(world, device, world[:lists][step[1]])
    elsif action == :move
      known = device[:seen].keys
      move(world, device, known[step[1] % known.size], world[:lists][step[2]], step[3] + 0.5)
    elsif action == :resend && device[:last]
      resend(world, device)
    elsif action == :catch_up
      device[:seen] = DB[:task_items].where(task_list_id: world[:lists]).to_hash(:id, :task_list_id)
    end
  end

  def device(world, name, steps)
    lambda do |writer|
      Thread.current[:writer] = writer
      steps.each { |step| run_step(world, world[:devices][name], step) }
    end
  end

  def pause_before_writes
    [[TaskLists::AddItem, :add_item], [TaskLists::UpdateItem, :update_item]].each do |service, write|
      allow(service).to receive(write).and_wrap_original do |original, *args|
        Thread.current[:writer].pause
        original.call(*args)
      end
    end
  end

  def placements_now(world)
    DB[:task_items].where(task_list_id: world[:lists]).to_hash(:id, %i[task_list_id position])
  end

  it "[SYNC-G-503 property] [SYNC-G-507 property] keeps every addition, and each item in one list at a position moved with it, however devices interleave" do
    # Its writer threads outlive a timed-out mutant and stall evilution's
    # in-process runs; it runs in every normal suite run
    skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

    pause_before_writes
    steps = Pbt.array(step, max: 5)
    order = Pbt.array(Pbt.constant_from(*devices), max: 15)
    SyncProperty.assert(Pbt.tuple(steps, steps, steps, order), num_runs: 100, committed: true) do |first, second, third, order|
      world = new_world
      interleaving = SyncInterleaving.new(**devices.zip([first, second, third]).to_h { |name, own| [name, device(world, name, own)] })
      order.each { |name| interleaving.advance(name) }
      interleaving.finish

      placed = placements_now(world)
      expect(world[:failures]).to eq([])
      expect(world[:added] - placed.keys).to eq([])
      placed.each do |item, placement|
        expect(world[:placements].fetch(item)).to include(placement)
      end
      world[:devices].each_value do |device|
        expect(caught_up(world, device)).to include(placed.slice(*world[:added]))
      end
    end
  end
end
