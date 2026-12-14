# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::ForceReset do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user)
  end

  def cursor_for(scope)
    Sync::Pull.call(scope: scope, cursor: nil, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:to]
  end

  def reset?(scope, cursor)
    Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value![:reset]
  end

  it "[SYNC-G-805] makes a workspace's clients reset on their next sync" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)

    expect(described_class.workspace(workspace[:id])).to eq([scope])
    expect(reset?(scope, cursor)).to be(true)
  end

  it "[SYNC-G-805] makes one user's clients reset, in their own scope and their workspaces" do
    own = "user:#{user[:id]}"
    shared = "workspace:#{workspace[:id]}"
    cursors = { own => cursor_for(own), shared => cursor_for(shared) }

    expect(described_class.user(user[:id])).to eq([own, shared])
    expect(cursors.map { |scope, cursor| reset?(scope, cursor) }).to eq([true, true])
  end

  it "[SYNC-G-1108] resets a client once: the cursor its reset gave pulls normally" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)
    described_class.everyone

    reset = Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value!

    expect(reset[:reset]).to be(true)
    expect(reset?(scope, reset[:to])).to be(false)
  end

  # The same queued renames, some stale, some refused, some with another
  # member's rename before or after them, sent by two clients of one user: one
  # through normal sync, the other reset before some of them, resending
  # each once after its reset as a client that lost the answer does
  describe "[SYNC-G-808] the outcome of a queued change" do
    def app = Rack::Lint.new(super)

    let(:other) { TestFactories.user }
    let(:step) do
      Pbt.tuple(Pbt.constant_from("Mine", "Ours", ""), Pbt.constant_from("Original", nil), Pbt.boolean, Pbt.boolean,
                Pbt.boolean
      )
    end

    def as(person, client)
      { "HTTP_COOKIE" => "session_token=#{TestFactories.session(user: person)[:token]}",
        "HTTP_X_CSRF_PROTECTION" => "1", "CONTENT_TYPE" => "application/json",
        "HTTP_SYNC_CLIENT_ID" => client }
    end

    def rename(event, name, headers, mutation_id, seen: nil)
      extra = { "HTTP_SYNC_MUTATION_ID" => mutation_id.to_s }
      if seen
        base = { objectType: "event", objectId: event[:id], values: { name: seen } }.to_json
        extra["HTTP_SYNC_BASE"] = URI.encode_www_form_component(base)
      end
      put "/api/events/#{event[:id]}", { name: name }.to_json, headers.merge(extra)
      [last_response.status, last_response.headers["Sync-Mutation-Outcome"], last_response.headers["Sync-Conflict-By"]]
    end

    # What each change came to, the event's final name and the overwrite
    # notices it gave
    def outcomes(steps, resets:)
      event = TestFactories.event(workspace: workspace, user: user, name: "Original")
      notices = DB[:notifications].where(kind: "change_overwritten")
      notices_before = notices.count
      mine = as(user, SecureRandom.uuid)
      theirs = as(other, SecureRandom.uuid)
      answers = steps.each_with_index.map do |(name, seen, other_first, other_after, reset_before), index|
        rename(event, "Theirs #{index}", theirs, (2 * index) + 1, seen: name_of(event)) if other_first
        answer = rename(event, name, mine, index + 1, seen: seen)
        rename(event, "Later #{index}", theirs, (2 * index) + 2, seen: name_of(event)) if other_after
        if resets && reset_before
          described_class.workspace(workspace[:id])
          expect(rename(event, name, mine, index + 1, seen: seen)).to eq(answer)
        end
        answer
      end
      [answers, name_of(event), notices.count - notices_before]
    end

    def name_of(event)
      DB[:events].where(id: event[:id]).get(:name)
    end

    it "[SYNC-G-808 property] is the same whether or not the client reset in between" do
      TestFactories.workspace_membership(workspace: workspace, user: other, role: "admin")
      SyncProperty.assert(Pbt.array(step, max: 8), num_runs: 30) do |steps|
        DB.run("SET CONSTRAINTS ALL DEFERRED")
        expect(outcomes(steps, resets: true)).to eq(outcomes(steps, resets: false))
      end
    end
  end

  it "makes every client reset" do
    scope = "workspace:#{workspace[:id]}"
    cursor = cursor_for(scope)

    expect(described_class.everyone).to include(scope)
    expect(reset?(scope, cursor)).to be(true)
  end

  it "leaves other scopes alone" do
    other = TestFactories.workspace
    TestFactories.workspace_membership(workspace: other, user: user)
    scope = "workspace:#{other[:id]}"
    cursor = cursor_for(scope)

    described_class.workspace(workspace[:id])

    expect(reset?(scope, cursor)).to be(false)
  end

  it "leaves the workspaces of other users alone" do
    other = TestFactories.workspace
    scope = "workspace:#{other[:id]}"
    TestFactories.workspace_membership(workspace: other, user: TestFactories.user)

    expect(described_class.user(user[:id])).not_to include(scope)
  end

  it "pokes each scope it reset, so connected clients pull now" do
    allow(DB).to receive(:notify).and_call_original

    scopes = described_class.user(user[:id])

    scopes.each do |scope|
      expect(DB).to have_received(:notify).with(Websocket::SyncPoker::CHANNEL, payload: scope)
    end
  end
end
