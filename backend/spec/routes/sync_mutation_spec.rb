# frozen_string_literal: true

require "spec_helper"

# Queued commands carry Sync-Client-ID and Sync-Mutation-ID (doc/sync/
# protocol-redesign.md, section 3): the server records the last mutation it
# processed per client and recognises every resend, however late.
RSpec.describe "Sync mutation numbers" do
  def app = Rack::Lint.new(super)

  let(:user) { TestFactories.user }
  let(:session) { TestFactories.session(user: user) }
  let(:headers) do
    { "HTTP_COOKIE" => "session_token=#{session[:token]}", "HTTP_X_CSRF_PROTECTION" => "1",
      "CONTENT_TYPE" => "application/json" }
  end
  let(:workspace) { TestFactories.workspace }
  let(:event) { TestFactories.event(workspace: workspace, user: user, name: "Original") }
  let(:client_id) { SecureRandom.uuid }

  before do
    TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
    event
    # Fire the setup's deferred change-log triggers now. In production a
    # request's transaction holds only its own writes; here the spec's setup
    # shares it, and would otherwise be logged under the first mutation.
    # Then defer the rest again, as in a request of its own.
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    DB.run("SET CONSTRAINTS ALL DEFERRED")
  end

  def rename(name, mutation_id:, client: client_id, extra: {})
    put "/api/events/#{event[:id]}", { name: name }.to_json,
        headers.merge("HTTP_SYNC_CLIENT_ID" => client, "HTTP_SYNC_MUTATION_ID" => mutation_id.to_s).merge(extra)
  end

  def event_name
    DB[:events].where(id: event[:id]).get(:name)
  end

  it "applies a new mutation and says so" do
    rename("Renamed", mutation_id: 1)

    expect(last_response.status).to eq(200)
    expect(last_response.headers["Sync-Mutation-Outcome"]).to eq("applied")
    expect(event_name).to eq("Renamed")
  end

  it "[SYNC-G-102] answers a resend with the stored outcome instead of applying it again" do
    rename("Mine", mutation_id: 1)
    first_body = last_response.body
    DB[:events].where(id: event[:id]).update(name: "Theirs")

    rename("Mine", mutation_id: 1)

    expect(event_name).to eq("Theirs")
    expect(last_response.status).to eq(200)
    expect(last_response.body).to eq(first_body)
    expect(last_response.headers["Sync-Mutation-Outcome"]).to eq("applied")
  end

  it "[SYNC-G-102] recognises a resend however late it comes" do
    rename("Mine", mutation_id: 1)
    DB[:events].where(id: event[:id]).update(name: "Theirs")
    Maintenance::PruneExpired.call(now: Time.now + (365 * 86_400))

    rename("Mine", mutation_id: 1)

    expect(event_name).to eq("Theirs")
  end

  # A client sends a change and loses the answer, goes away for any number
  # of days, during which the nightly maintenance runs and its session may
  # expire, then comes back signed in, resends it and sends the next
  it "[SYNC-G-803 property] [SYNC-G-102 property] loses and doubles no queued change, however long the client was away" do
    day = 86_400
    days_away = Pbt.one_of(Pbt.integer(min: 0, max: 400), Pbt.constant_from(29, 30, 31, Session::EXPIRY_DAYS))
    SyncProperty.assert(days_away, num_runs: 30) do |days|
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
      away = TestFactories.event(workspace: workspace, user: user, name: "Original")
      scope = "workspace:#{workspace[:id]}"
      cursor = Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: client_id, verify: false,
                               now: Time.now
      ).value![:to]
      queued = lambda do |name, mutation_id, cookie|
        put "/api/events/#{away[:id]}", { name: name }.to_json,
            headers.merge("HTTP_COOKIE" => cookie, "HTTP_SYNC_CLIENT_ID" => client_id,
                          "HTTP_SYNC_MUTATION_ID" => mutation_id.to_s
            )
        last_response
      end
      first = queued.call("Mine", 1, "session_token=#{TestFactories.session(user: user)[:token]}")
      DB[:events].where(id: away[:id]).update(name: "Theirs")
      back = Time.now + (days * day)
      Maintenance::PruneExpired.call(now: back)
      cookie = "session_token=#{TestFactories.session(user: user)[:token]}"

      resent = queued.call("Mine", 1, cookie)
      expect([resent.status, resent.body]).to eq([first.status, first.body])
      expect(DB[:events].where(id: away[:id]).get(:name)).to eq("Theirs")
      expect(queued.call("Later", 2, cookie).headers["Sync-Mutation-Outcome"]).to eq("applied")
      caught_up = Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: client_id,
                                  verify: false, now: back
      ).value!
      names = caught_up[:objects].select { |object| object[:id] == away[:id] }.map { |object| object[:name] }
      expect(names).to eq(["Later"])
      # A reset confirms every mutation the server processed
      expect(caught_up[:reset] || caught_up[:confirmedMutations].include?(2)).to be(true)
    end
  end

  it "[SYNC-G-109] runs a mutation's side effects once, however often it is resent" do
    TestFactories.attendance(event: event, user: user)
    allow(Expenses::OnAdded).to receive(:call)
    expense = { event_id: event[:id], description: "Groceries", amount: 10,
                start_date: Date.today.iso8601, end_date: Date.today.iso8601 }.to_json
    sync = { "HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1" }

    2.times { post "/api/expenses", expense, headers.merge(sync) }

    expect(Expenses::OnAdded).to have_received(:call).once
  end

  it "[SYNC-G-109] keeps no side effect of a mutation that rolls back" do
    attendee = TestFactories.user
    TestFactories.attendance(event: event, user: user)
    TestFactories.attendance(event: event, user: attendee)
    DB[:user_notification_preferences].insert(user_id: attendee[:id], kind: "expense_added", channel: "email", enabled: true)
    allow(APP_CONFIG).to receive(:test?).and_return(false)
    allow(Expenses::Create).to receive(:call).and_wrap_original do |original, **args|
      original.call(**args)
      Dry::Monads::Failure(ServiceError.new(code: :unavailable, message: "Try again soon"))
    end
    expense = { event_id: event[:id], description: "Groceries", amount: 10,
                start_date: Date.today.iso8601, end_date: Date.today.iso8601 }.to_json

    post "/api/expenses", expense, headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")

    expect(last_response.status).to eq(500)
    expect(DB[:async_jobs].count).to eq(0)
    expect(DB[:notifications].where(user_id: attendee[:id]).count).to eq(0)
  end

  it "[SYNC-G-109] runs a mutation's side effects once when a resend arrives while it runs", :committed do
    rename("First", mutation_id: 1)
    TestFactories.attendance(event: event, user: user)
    allow(Expenses::OnAdded).to receive(:call) { Thread.current[:writer].pause }
    expense = { event_id: event[:id], description: "Groceries", amount: 10,
                start_date: Date.today.iso8601, end_date: Date.today.iso8601 }.to_json
    env = headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "2",
                        "CONTENT_TYPE" => "application/json", input: expense
    )
    send_it = lambda do |writer|
      Thread.current[:writer] = writer
      Rack::MockRequest.new(app).post("/api/expenses", env)
    end
    interleaving = SyncInterleaving.new(original: send_it, resend: send_it)

    interleaving.advance(:original)
    interleaving.advance(:resend)
    interleaving.finish

    expect(Expenses::OnAdded).to have_received(:call).once
    expect(DB[:expenses].where(description: "Groceries").count).to eq(1)
  end

  # The client's row lock serialises a client's mutations: a resend that
  # arrives while the original still runs waits for it, then gets its outcome
  it "[SYNC-G-102] makes a resend wait for the original to finish", :committed do
    rename("First", mutation_id: 1)
    env = headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "2")
    allow(Events::Update).to receive(:call).and_wrap_original do |original, **args|
      Thread.current[:writer].pause
      original.call(**args)
    end
    responses = {}
    send_it = lambda do |name, writer|
      Thread.current[:writer] = writer
      responses[name] = Rack::MockRequest.new(app)
                                         .put("/api/events/#{event[:id]}", env.merge(input: { name: "Second" }.to_json))
    end
    interleaving = SyncInterleaving.new(original: ->(writer) { send_it.call(:original, writer) },
                                        resend: ->(writer) { send_it.call(:resend, writer) }
                                       )

    interleaving.advance(:original)
    interleaving.advance(:resend)
    interleaving.finish

    expect(responses.transform_values(&:body).values.uniq.size).to eq(1)
    expect(responses[:resend].headers["sync-mutation-outcome"]).to eq("applied")
    expect(Events::Update).to have_received(:call).once
  end

  it "treats any number at or below the last one processed as done" do
    rename("Second", mutation_id: 2)

    rename("First", mutation_id: 1)

    expect(event_name).to eq("Second")
  end

  it "records a rejection and answers resends with it" do
    put "/api/events/#{event[:id]}", { name: "" }.to_json,
        headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")
    expect(last_response.status).to eq(400)
    expect(last_response.headers["Sync-Mutation-Outcome"]).to eq("rejected")
    expect(last_response.headers).not_to have_key("Sync-Conflict-By")
    expect(last_response.headers).not_to have_key("Sync-Mutation-Scopes")

    rename("Renamed", mutation_id: 1)

    expect(last_response.status).to eq(400)
    expect(event_name).to eq("Original")
  end

  # Auditable writes a row for every denied or failed service call; a
  # rejection must keep it, like any request without sync headers.
  it "keeps the audit trail of a rejected mutation" do
    outsider = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: outsider, role: "member")
    outsider_session = TestFactories.session(user: outsider)

    expect do
      put "/api/events/#{event[:id]}", { name: "Nope" }.to_json,
          headers.merge("HTTP_COOKIE" => "session_token=#{outsider_session[:token]}",
                        "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1"
          )
    end.to(change { DB[:audit_log_entries].count })
    expect(last_response.headers["Sync-Mutation-Outcome"]).to eq("rejected")
  end

  it "[SYNC-G-106] refuses a client that belongs to another user" do
    rename("Mine", mutation_id: 1)
    other = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: other, role: "admin")
    other_session = TestFactories.session(user: other)

    put "/api/events/#{event[:id]}", { name: "Hijack" }.to_json,
        headers.merge("HTTP_COOKIE" => "session_token=#{other_session[:token]}",
                      "HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "2"
        )

    expect(last_response.status).to eq(403)
    expect(JSON.parse(last_response.body)).to eq("error" => "This client belongs to another user")
    expect(last_response.headers["Content-Type"]).to eq("application/json")
    expect(event_name).to eq("Mine")
  end

  describe "a change that names who made it" do
    def rename_as(user_id)
      put "/api/events/#{event[:id]}", { name: "Renamed" }.to_json,
          headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1", "HTTP_SYNC_USER_ID" => user_id)
    end

    it "is applied in their own session" do
      rename_as(user[:id])

      expect(last_response.status).to eq(200)
      expect(event_name).to eq("Renamed")
    end

    # The browser's session can become another user's before the page that
    # sends the change finds out. The change is still its maker's, so the
    # client keeps it instead of taking this for a rejection.
    it "[SYNC-G-106] [SYNC-G-103] is refused for now in another user's session" do
      name_before = event_name

      rename_as(SecureRandom.uuid)

      expect([last_response.status, last_response.headers["Retry-After"]]).to eq([409, "5"])
      expect(last_response.headers["Sync-Refused"]).to eq("another-user")
      expect(JSON.parse(last_response.body)).to eq("error" => "This change was made by another user")
      expect(event_name).to eq(name_before)
    end

    it "[SYNC-G-106] doesn't give its client to the user of that session" do
      rename_as(SecureRandom.uuid)

      expect(DB[:sync_clients].where(client_id: client_id).count).to eq(0)
    end
  end

  it "tags the changes it makes with the mutation" do
    rename("Renamed", mutation_id: 4)

    entry = DB[:sync_changes].where(object_type: "event", object_id: event[:id]).order(:seq).last
    expect(entry).to include(client_id: client_id, mutation_id: 4)
  end

  it "[SYNC-G-403] names the scopes a mutation changed, so the client knows what confirms it" do
    rename("Renamed", mutation_id: 1)

    expect(last_response.headers["Sync-Mutation-Scopes"]).to eq("workspace:#{workspace[:id]}")
  end

  describe "[SYNC-G-315] where each returned object belongs" do
    def create_workspace(id, mutation_id:)
      post "/api/workspaces", { id: id, name: "Club", timezone: "Europe/Amsterdam" }.to_json,
           headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => mutation_id.to_s)
    end

    it "names the scopes each object it returns was changed in" do
      id = SecureRandom.uuid
      create_workspace(id, mutation_id: 1)

      body = JSON.parse(last_response.body)
      member = body["objects"].find { |object| object["objectType"] == "member" }
      both = ["user:#{user[:id]}", "workspace:#{id}"]
      expect(body["objectScopes"]).to eq(id => both, member["id"] => both)
      expect(last_response.headers["Sync-Mutation-Scopes"]).to eq(both.join(","))
    end

    it "names them again when answering a resend" do
      id = SecureRandom.uuid
      create_workspace(id, mutation_id: 1)
      first = JSON.parse(last_response.body)

      create_workspace(id, mutation_id: 1)

      expect(JSON.parse(last_response.body)).to eq(first)
    end

    it "leaves an answer without objects as the route gave it" do
      put "/api/events/#{event[:id]}", { name: "" }.to_json,
          headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")

      expect(last_response.status).to eq(400)
      expect(JSON.parse(last_response.body)).not_to have_key("objectScopes")
    end
  end

  it "names the same scopes when answering a resend" do
    rename("Renamed", mutation_id: 1)
    rename("Renamed", mutation_id: 1)

    expect(last_response.headers["Sync-Mutation-Scopes"]).to eq("workspace:#{workspace[:id]}")
  end

  describe "[SYNC-G-504] overwrites" do
    let(:other) { TestFactories.user }
    let(:other_session) { TestFactories.session(user: other) }

    before { TestFactories.workspace_membership(workspace: workspace, user: other, role: "admin") }

    def rename_as_other(name, seen:, client: SecureRandom.uuid)
      base = URI.encode_www_form_component({ objectType: "event", objectId: event[:id], values: { name: seen } }.to_json)
      put "/api/events/#{event[:id]}", { name: name }.to_json,
          headers.merge("HTTP_COOKIE" => "session_token=#{other_session[:token]}",
                        "HTTP_SYNC_CLIENT_ID" => client, "HTTP_SYNC_MUTATION_ID" => "1",
                        "HTTP_SYNC_BASE" => base
          )
    end

    def overwrite_notices(of = user)
      DB[:notifications].where(user_id: of[:id], kind: "change_overwritten").all
    end

    def base_header(object_type, id, values)
      { "HTTP_SYNC_BASE" => URI.encode_www_form_component({ objectType: object_type, objectId: id, values: values }.to_json) }
    end

    def rename_as_me(name)
      rename(name, mutation_id: 1, extra: base_header("event", event[:id], { name: "Original" }))
    end

    it "keeps the change when telling the author fails" do
      rename_as_me("Mine")
      allow(APP_CONFIG).to receive(:test?).and_return(false)
      allow(Notifications::Dispatch).to receive(:call) { DB[:notifications].insert(user_id: SecureRandom.uuid) }

      rename_as_other("Theirs", seen: "Original")

      expect(last_response.status).to eq(200)
      expect(event_name).to eq("Theirs")
    end

    it "tells the author of the replaced field, not whoever changed the object last" do
      third = TestFactories.user
      TestFactories.workspace_membership(workspace: workspace, user: third, role: "admin")
      third_session = TestFactories.session(user: third)
      rename_as_me("Mine")
      put "/api/events/#{event[:id]}", { description: "Words" }.to_json,
          headers.merge("HTTP_COOKIE" => "session_token=#{third_session[:token]}",
                        "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1"
          )
                 .merge(base_header("event", event[:id], { description: nil }))

      rename_as_other("Theirs", seen: "Original")

      expect(overwrite_notices.size).to eq(1)
      expect(overwrite_notices(third)).to be_empty
    end

    it "tells a user whose value a concurrent change replaced, and what it was" do
      rename_as_me("Mine")

      rename_as_other("Theirs", seen: "Original")

      expect(overwrite_notices.size).to eq(1)
      expect(overwrite_notices.first[:data].to_s).to include("Mine")
    end

    # Both read the event before either writes; the second must still judge
    # against the name the first set, not the one they both read
    it "tells a user whose value a racing change replaced, and what it was", :committed do
      # Its writer threads outlive a timed-out mutant and stall evilution's
      # in-process runs; it runs in every normal suite run
      skip "not under mutation testing" if ENV.key?("MUTATION_RUN")

      allow(Events::Update).to receive(:call).and_wrap_original do |original, **args|
        Thread.current[:writer].pause
        original.call(**args)
      end
      send_it = lambda do |token, name|
        lambda do |writer|
          Thread.current[:writer] = writer
          env = headers.merge("HTTP_COOKIE" => "session_token=#{token}", "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid,
                              "HTTP_SYNC_MUTATION_ID" => "1", input: { name: name }.to_json
          ).merge(base_header("event", event[:id], { name: "Original" }))
          Rack::MockRequest.new(app).put("/api/events/#{event[:id]}", env)
        end
      end
      interleaving = SyncInterleaving.new(mine: send_it.call(session[:token], "Mine"),
                                          theirs: send_it.call(other_session[:token], "Theirs")
                                         )

      interleaving.advance(:mine)
      interleaving.advance(:theirs)
      interleaving.finish

      expect(event_name).to eq("Theirs")
      expect(overwrite_notices.map { |notice| notice[:data]["body"] }).to eq(["Your name was “Mine”."])
    end

    it "puts the user's value back when they send it again as a new change, telling nobody" do
      rename_as_me("Mine")
      rename_as_other("Theirs", seen: "Original")

      rename("Mine", mutation_id: 2, extra: base_header("event", event[:id], { name: "Theirs" }))

      expect(last_response.status).to eq(200)
      expect(event_name).to eq("Mine")
      expect(overwrite_notices.size).to eq(1)
      expect(overwrite_notices(other)).to be_empty
    end

    it "says nothing to an author who has since left the workspace" do
      rename_as_me("Mine")
      DB[:workspace_memberships].where(workspace_id: workspace[:id], user_id: user[:id]).delete

      rename_as_other("Theirs", seen: "Original")

      expect(overwrite_notices).to be_empty
    end

    it "ignores a base naming an object outside the user's workspaces" do
      foreign = TestFactories.event(workspace: TestFactories.workspace, user: TestFactories.user)
      base = URI.encode_www_form_component({ objectType: "event", objectId: foreign[:id], values: { name: "x" } }.to_json)

      request = Struct.new(:env).new({ SyncOverwrites::HEADER => base })

      expect(SyncOverwrites.before(request, User.find(other[:id]))).to be_nil
    end

    it "[SYNC-G-604] names who changed it first when a stale change is rejected" do
      rename_as_me("Mine")
      user_row = DB[:users].where(id: user[:id]).first

      rename_as_other("", seen: "Original")

      expect(last_response.status).to eq(400)
      expect(URI.decode_www_form_component(last_response.headers["Sync-Conflict-By"].to_s)).to eq(user_row[:name])
    end

    it "[SYNC-G-604] names nobody when the change is applied" do
      rename_as_me("Mine")

      rename_as_other("Theirs", seen: "Original")

      expect(last_response.status).to eq(200)
      expect(last_response.headers["Sync-Conflict-By"]).to be_nil
    end

    it "[SYNC-G-604] still names who changed it first when the rejection is sent again for a resend" do
      rename_as_me("Mine")
      other_client = SecureRandom.uuid
      rename_as_other("", seen: "Original", client: other_client)
      user_name = DB[:users].where(id: user[:id]).get(:name)

      rename_as_other("", seen: "Original", client: other_client)

      expect(last_response.headers["Sync-Mutation-Outcome"]).to eq("rejected")
      expect(URI.decode_www_form_component(last_response.headers["Sync-Conflict-By"].to_s)).to eq(user_name)
    end

    # Clients decode it with decodeURIComponent, which leaves a "+" as is
    it "encodes a space in the conflicting user's name as %20" do
      DB[:users].where(id: user[:id]).update(name: "Jane Doe")
      rename_as_me("Mine")

      rename_as_other("", seen: "Original")

      expect(last_response.headers["Sync-Conflict-By"]).to eq("Jane%20Doe")
    end

    # A long value goes as its digest, to keep the header line short
    def describe_as_other(description, seen_digest:)
      values = { description: { sha256: seen_digest } }
      base = URI.encode_www_form_component({ objectType: "event", objectId: event[:id], values: values }.to_json)
      put "/api/events/#{event[:id]}", { description: description }.to_json,
          headers.merge("HTTP_COOKIE" => "session_token=#{other_session[:token]}",
                        "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1",
                        "HTTP_SYNC_BASE" => base
          )
    end

    def describe_as_me(description)
      put "/api/events/#{event[:id]}", { description: description }.to_json,
          headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")
                 .merge(base_header("event", event[:id], { description: nil }))
    end

    # A long value goes as its digest, to keep the header line short
    it "tells a user whose long value a concurrent change replaced, from its digest" do
      describe_as_me("Mine")

      describe_as_other("Theirs", seen_digest: Digest::SHA256.hexdigest("Original words. " * 20))

      expect(overwrite_notices.size).to eq(1)
      expect(overwrite_notices.first[:data].to_s).to include("Mine")
    end

    it "says nothing when the other user had seen the long value, by its digest" do
      mine = ("My words. " * 20).strip
      describe_as_me(mine)

      describe_as_other("Theirs", seen_digest: Digest::SHA256.hexdigest(mine))

      expect(overwrite_notices).to be_empty
    end

    # A job, an admin or an older client: nobody provably set the value
    it "says nothing when the replaced value was set without a base" do
      rename("Mine", mutation_id: 1)

      rename_as_other("Theirs", seen: "Original")

      expect(overwrite_notices).to be_empty
    end

    # Its serializer adds the list's items before the list itself
    it "tells the author of a replaced task list name" do
      list = TestFactories.task_list(workspace: workspace, user: user, name: "Original")
      TestFactories.task_item(task_list: list, user: user, content: "Milk")
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
      path = "/api/task-lists/#{list[:id]}"
      put path, { name: "Mine" }.to_json,
          headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")
                 .merge(base_header("taskList", list[:id], { name: "Original" }))

      put path, { name: "Theirs" }.to_json,
          headers.merge("HTTP_COOKIE" => "session_token=#{other_session[:token]}",
                        "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1"
          )
                 .merge(base_header("taskList", list[:id], { name: "Original" }))

      expect(overwrite_notices.size).to eq(1)
      expect(overwrite_notices.first[:data].to_s).to include("Mine")
    end

    it "says nothing when the other user had seen the change" do
      rename_as_me("Mine")

      rename_as_other("Theirs", seen: "Mine")

      expect(overwrite_notices).to be_empty
    end

    # Their serialized form carries no workspaceId, unlike an event's
    it "tells the author of a replaced task item's content" do
      list = TestFactories.task_list(workspace: workspace, user: user)
      item = TestFactories.task_item(task_list: list, user: user, content: "Original")
      DB.run("SET CONSTRAINTS ALL IMMEDIATE")
      path = "/api/task-lists/#{list[:id]}/items/#{item[:id]}"
      put path, { content: "Mine" }.to_json,
          headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")
                 .merge(base_header("taskItem", item[:id], { content: "Original" }))

      base = URI.encode_www_form_component({ objectType: "taskItem", objectId: item[:id], values: { content: "Original" } }.to_json)
      put path, { content: "Theirs" }.to_json,
          headers.merge("HTTP_COOKIE" => "session_token=#{other_session[:token]}",
                        "HTTP_SYNC_CLIENT_ID" => SecureRandom.uuid, "HTTP_SYNC_MUTATION_ID" => "1",
                        "HTTP_SYNC_BASE" => base
          )

      expect(overwrite_notices.size).to eq(1)
      expect(overwrite_notices.first[:data].to_s).to include("Mine")
    end
  end

  it "[SYNC-G-1104] runs the request with its mutation in the log context" do
    seen = nil
    allow(Events::Update).to receive(:call).and_wrap_original do |original, **args|
      seen = RequestContext.sync_mutation
      original.call(**args)
    end

    rename("Renamed", mutation_id: 3)

    expect(seen).to eq("#{client_id}:3")
  end

  it "[SYNC-G-1101] logs how long each mutation took and how it ended" do
    lines = []
    allow(APP_LOGGER).to receive(:info) { |&block| lines << block&.call }

    rename("Renamed", mutation_id: 1)

    expect(lines).to include(match(/\[SyncMetrics\] mutation protocol=\d+ outcome=applied status=200 ms=\d+/))
  end

  it "forgets outcomes the client acknowledged" do
    rename("First", mutation_id: 1)
    rename("Second", mutation_id: 2, extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "1" })

    expect(DB[:sync_mutation_outcomes].where(client_id: client_id).select_map(:mutation_id)).to eq([2])
  end

  # The client retries a 5xx but rejects a plain 500 without a body it knows,
  # so the route's own answer must reach it
  it "passes on a route's server error and keeps the mutation open for a retry" do
    allow(Events::Update).to receive(:call)
      .and_return(Dry::Monads::Failure(ServiceError.new(code: :unavailable, message: "Try again soon")))

    rename("Renamed", mutation_id: 1)

    expect(last_response.status).to eq(500)
    expect(JSON.parse(last_response.body)).to include("error" => "Try again soon")
    expect(last_response.headers).not_to have_key("Sync-Mutation-Outcome")
    expect(Events::Update).to have_received(:call).once
    expect(DB[:sync_mutation_outcomes].where(client_id: client_id).count).to eq(0)

    allow(Events::Update).to receive(:call).and_call_original
    rename("Renamed", mutation_id: 1)

    expect(event_name).to eq("Renamed")
  end

  it "answers a path no route serves with 404" do
    post "/api/no-such-thing", "{}",
         headers.merge("HTTP_SYNC_CLIENT_ID" => client_id, "HTTP_SYNC_MUTATION_ID" => "1")

    expect(last_response.status).to eq(404)
  end

  it "answers a path no route serves with 404 without the headers too" do
    post "/api/no-such-thing", "{}", headers

    expect(last_response.status).to eq(404)
  end

  it "runs requests without the headers as they are" do
    put "/api/events/#{event[:id]}", { name: "Plain" }.to_json, headers

    expect(last_response.headers).not_to have_key("Sync-Mutation-Outcome")
    expect(event_name).to eq("Plain")
  end
end
