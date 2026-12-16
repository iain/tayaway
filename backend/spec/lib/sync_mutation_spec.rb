# frozen_string_literal: true

require "spec_helper"

# SyncMutation around a stand-in route, for answers and change-log entries no
# real route gives. spec/routes/sync_mutation_spec.rb covers it end to end.
RSpec.describe SyncMutation do
  let(:user) { User.find(TestFactories.user[:id]) }
  let(:client_id) { SecureRandom.uuid }

  # Fire the setup's deferred change-log triggers now, so they aren't logged
  # under the first mutation, and defer the rest as a request's would be
  before do
    user
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    DB.run("SET CONSTRAINTS ALL DEFERRED")
  end

  def request(mutation_id: "1", client: client_id, method: "POST", extra: {})
    Struct.new(:request_method, :env).new(method, { "HTTP_SYNC_CLIENT_ID" => client, "HTTP_SYNC_MUTATION_ID" => mutation_id }.merge(extra))
  end

  # The answer the request halts with, or :passed_on when SyncMutation lets
  # routing go on
  def answer(route_answer, as: user, **request_options)
    catch(:halt) do
      described_class.wrap(request: request(**request_options), user: as) do
        yield if block_given?
        throw :halt, route_answer if route_answer
        :not_halted
      end
      :passed_on
    end
  end

  def outcomes
    DB[:sync_mutation_outcomes].where(client_id: client_id).order(:mutation_id).select_map(%i[mutation_id response_status])
  end

  def last_mutation_id
    DB[:sync_clients].where(client_id: client_id).get(:last_mutation_id)
  end

  # Rack bodies register callbacks on close, such as releasing a
  # connection; reading the body to store it must not skip them
  it "closes the route's body once it has read it" do
    body = ["{", "}"]
    closed = false
    body.define_singleton_method(:close) { closed = true }

    answer([200, {}, body])

    expect(closed).to be(true)
    expect(DB[:sync_mutation_outcomes].where(client_id: client_id).get(:response_body)).to eq("{}")
  end

  describe "when the database aborts the transaction as a deadlock" do
    def deadlocked
      answer(nil) do
        DB[:sync_mutation_outcomes].insert(client_id: client_id, mutation_id: 9, response_status: 200, response_body: "{}")
        raise Sequel::SerializationFailure, "deadlock detected"
      end
    end

    it "answers 503 with Retry-After, which the client retries with the same number" do
      status, headers, = deadlocked

      expect([status, headers["retry-after"]]).to eq([503, "1"])
    end

    it "keeps nothing, so the resend runs the mutation again" do
      deadlocked

      expect(outcomes).to eq([])
      expect(DB[:sync_clients].where(client_id: client_id).count).to eq(0)
    end
  end

  describe "which answers settle a mutation" do
    [[200, "applied"], [299, "applied"], [400, "rejected"], [499, "rejected"]].each do |status, outcome|
      it "records #{status} as #{outcome}" do
        expect(answer([status, {}, ["{}"]]))
          .to eq([status, { "content-type" => "application/json", "sync-mutation-outcome" => outcome }, ["{}"]])
        expect(outcomes).to eq([[1, status]])
        expect(last_mutation_id).to eq(1)
      end
    end

    [199, 300, 399, 500].each do |status|
      it "passes #{status} on as the route gave it and keeps nothing" do
        route_answer = [status, { "x-route" => "yes" }, ["{}"]]

        expect(answer(route_answer)).to eq(route_answer)
        expect(DB[:sync_clients].where(client_id: client_id).count).to eq(0)
        expect(outcomes).to eq([])
      end
    end

    it "keeps nothing a route that fails wrote" do
      answer([500, {}, ["{}"]]) do
        DB[:sync_mutation_outcomes].insert(client_id: client_id, mutation_id: 9, response_status: 200, response_body: "{}")
      end

      expect(DB[:sync_mutation_outcomes].count).to eq(0)
    end

    it "lets routing go on when no route answers" do
      expect(answer(nil)).to eq(:passed_on)
      expect(DB[:sync_clients].where(client_id: client_id).count).to eq(0)
    end
  end

  describe "which requests it numbers" do
    def numbered?(**options)
      answer([200, {}, ["{}"]], **options)
      DB[:sync_clients].where(client_id: options.fetch(:client, client_id)).count == 1
    end

    it "numbers every method that changes something" do
      expect(%w[POST PUT PATCH DELETE].map { |method| numbered?(method: method, mutation_id: "1") })
        .to eq([true, true, true, true])
    end

    it "leaves a read alone" do
      expect(numbered?(method: "GET")).to be(false)
    end

    it "leaves a request without a user alone" do
      expect(answer([401, {}, ["{}"]], as: nil)).to eq([401, {}, ["{}"]])
      expect(DB[:sync_clients].count).to eq(0)
    end

    it "leaves a client id that is no UUID alone" do
      answer([200, {}, ["{}"]], client: "client-1")

      expect(DB[:sync_clients].count).to eq(0)
    end

    ["0", "-1", "1.5", "one", "0x1f", ""].each do |number|
      it "leaves mutation number #{number.inspect} alone" do
        expect(numbered?(mutation_id: number)).to be(false)
      end
    end

    it "reads a mutation number in decimal" do
      answer([200, {}, ["{}"]], mutation_id: "010")

      expect(last_mutation_id).to eq(10)
    end
  end

  describe "the client's row" do
    it "stamps when the client last sent a mutation" do
      answer([200, {}, ["{}"]])
      DB[:sync_clients].where(client_id: client_id).update(updated_at: Time.now - 86_400)

      answer([200, {}, ["{}"]], mutation_id: "2")

      expect(DB[:sync_clients].where(client_id: client_id).get(:updated_at)).to be > Time.now - 3600
    end

    it "moves only its own client's number" do
      other = SecureRandom.uuid
      answer([200, {}, ["{}"]], client: other, mutation_id: "5")

      answer([200, {}, ["{}"]], mutation_id: "7")

      expect(DB[:sync_clients].where(client_id: other).get(:last_mutation_id)).to eq(5)
    end
  end

  describe "acknowledged outcomes" do
    before do
      (1..3).each { |number| answer([200, {}, ["{}"]], mutation_id: number.to_s) }
    end

    it "forgets the outcomes up to the acknowledged number" do
      answer([200, {}, ["{}"]], mutation_id: "4", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "2" })

      expect(outcomes.map(&:first)).to eq([3, 4])
    end

    it "reads the acknowledged number in decimal" do
      answer([200, {}, ["{}"]], mutation_id: "4", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "09" })

      expect(outcomes.map(&:first)).to eq([4])
    end

    it "ignores an acknowledgement that is no decimal number" do
      answer([200, {}, ["{}"]], mutation_id: "4", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "3a" })

      expect(outcomes.map(&:first)).to eq([1, 2, 3, 4])
    end

    it "ignores an acknowledgement that is no number" do
      answer([200, {}, ["{}"]], mutation_id: "4", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "0x3" })

      expect(outcomes.map(&:first)).to eq([1, 2, 3, 4])
    end

    it "forgets only its own client's outcomes" do
      other = SecureRandom.uuid
      answer([200, {}, ["{}"]], client: other)

      answer([200, {}, ["{}"]], mutation_id: "4", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "3" })

      expect(DB[:sync_mutation_outcomes].where(client_id: other).count).to eq(1)
    end

    it "forgets them on a resend too" do
      answer([200, {}, ["{}"]], mutation_id: "3", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "2" })

      expect(outcomes.map(&:first)).to eq([3])
    end

    it "remembers them when the mutation fails" do
      answer([500, {}, ["{}"]], mutation_id: "4", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "3" })

      expect(outcomes.map(&:first)).to eq([1, 2, 3])
    end
  end

  describe "a resend" do
    it "gets its own mutation's stored outcome, not another's" do
      other = SecureRandom.uuid
      answer([200, {}, ['{"other":1}']], client: other, mutation_id: "2")
      answer([200, {}, ['{"first":1}']])
      answer([422, {}, ['{"second":1}']], mutation_id: "2")

      expect(answer([200, {}, ["{}"]], mutation_id: "2"))
        .to eq([422, { "content-type" => "application/json", "sync-mutation-outcome" => "rejected" }, ['{"second":1}']])
    end

    it "says duplicate once its outcome was forgotten" do
      answer([200, {}, ['{"first":1}']])
      answer([200, {}, ["{}"]], mutation_id: "2", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "1" })

      expect(answer([200, {}, ['{"again":1}']], mutation_id: "1"))
        .to eq([200, { "content-type" => "application/json", "sync-mutation-outcome" => "duplicate" }, ["{}"]])
    end

    it "doesn't run the route" do
      answer([200, {}, ["{}"]])
      ran = false

      answer([200, {}, ["{}"]]) { ran = true }

      expect(ran).to be(false)
    end
  end

  it "refuses a client that belongs to another user, without touching its outcomes" do
    answer([200, {}, ["{}"]])
    stranger = User.find(TestFactories.user[:id])

    expect(answer([200, {}, ["{}"]], as: stranger, mutation_id: "2", extra: { "HTTP_SYNC_ACKED_MUTATION_ID" => "1" }))
      .to eq([403, { "content-type" => "application/json" }, ['{"error":"This client belongs to another user"}']])
    expect(outcomes).to eq([[1, 200]])
    expect(last_mutation_id).to eq(1)
  end

  describe "what it says changed" do
    let(:first) { "00000000-0000-4000-8000-000000000001" }
    let(:second) { "00000000-0000-4000-8000-000000000002" }

    # Change-log entries as the trigger writes them, tagged with this
    # client's mutation 1 unless given others
    def log(object_id, scope, client: client_id, mutation_id: 1)
      seq = DB[:sync_changes].where(scope: scope).max(:seq).to_i + 1
      DB[:sync_changes].insert(scope: scope, seq: seq, object_type: "event", object_id: object_id, op: "upsert",
                               client_id: client, mutation_id: mutation_id
      )
    end

    def change_both
      log(second, "workspace:b")
      log(second, "user:a")
      log(second, "workspace:b")
      log(first, "workspace:c")
      log(first, "workspace:b")
      log(second, "workspace:x", client: SecureRandom.uuid)
      log(second, "workspace:y", mutation_id: 2)
    end

    it "names every scope the mutation changed, in order" do
      status, headers, = answer([200, {}, ["{}"]]) { change_both }

      expect([status, headers["sync-mutation-scopes"]]).to eq([200, "user:a,workspace:b,workspace:c"])
    end

    it "names nothing when the mutation changed nothing" do
      _status, headers, = answer([422, {}, ["{}"]])

      expect(headers).not_to have_key("sync-mutation-scopes")
    end

    it "names where each returned object changed" do
      _status, _headers, body = answer([200, {}, [JSON.dump(objects: [{ id: second }])]]) { change_both }

      expect(JSON.parse(body.first)).to eq("objects" => [{ "id" => second }],
                                           "objectScopes" => { second => ["user:a", "workspace:b"] }
                                          )
    end

    it "stores the answer with them, for a resend" do
      first_answer = answer([200, {}, [JSON.dump(objects: [{ id: second }])]]) { change_both }

      expect(answer([200, {}, ["{}"]])).to eq(first_answer)
    end

    ["[1]", '"text"', "not json", '{"objects":"none"}', ""].each do |body|
      it "leaves the body #{body.inspect} as the route gave it" do
        expect(answer([200, {}, [body]]) { change_both }.last).to eq([body])
      end
    end

    it "finds what the triggers log at the end of the request" do
      _status, headers, = answer([200, {}, ["{}"]]) do
        TestFactories.workspace_membership(workspace: TestFactories.workspace, user: { id: user.id })
      end

      expect(headers["sync-mutation-scopes"]).to include("user:#{user.id}")
    end
  end

  describe "the metrics line" do
    let(:lines) { [] }

    before do
      allow(APP_LOGGER).to receive(:info) { |&block| lines << block.call }
      allow(Process).to receive(:clock_gettime).and_call_original
      allow(Process).to receive(:clock_gettime).with(Process::CLOCK_MONOTONIC, :millisecond).and_return(1000, 1250)
    end

    it "says how a mutation ended, from which protocol, and how long it took" do
      answer([422, {}, ["{}"]], extra: { "HTTP_X_CLIENT_VERSION" => "3" })

      expect(lines).to eq(["[SyncMetrics] mutation protocol=3 outcome=rejected status=422 ms=250"])
    end

    it "says when nothing was recorded" do
      answer([500, {}, ["{}"]])

      expect(lines).to eq(["[SyncMetrics] mutation protocol=0 outcome=unrecorded status=500 ms=250"])
    end

    it "says when no route answered" do
      answer(nil)

      expect(lines).to eq(["[SyncMetrics] mutation protocol=0 outcome=unrouted status=none ms=250"])
    end
  end
end
