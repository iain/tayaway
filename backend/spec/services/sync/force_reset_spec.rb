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

  describe "by client version" do
    let(:old_client) { SecureRandom.uuid }
    let(:new_client) { SecureRandom.uuid }
    let(:own) { "user:#{user[:id]}" }
    let(:shared) { "workspace:#{workspace[:id]}" }

    before do
      Sync::ClientVersion.record(client_id: old_client, user_id: user[:id], protocol_version: 3)
      Sync::ClientVersion.record(client_id: new_client, user_id: user[:id], protocol_version: 4)
    end

    def pull(scope, cursor, client, now: Time.now)
      Sync::Pull.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: client, verify: false,
                      now: now
      ).value!
    end

    it "[SYNC-G-805] makes the clients on one version reset, in every scope they sync, and no others" do
      cursors = [own, shared].product([old_client, new_client]).to_h do |scope, client|
        [[scope, client], pull(scope, nil, client)[:to]]
      end

      expect(described_class.protocol(3)).to eq([old_client])
      resets = cursors.to_h { |(scope, client), cursor| [[scope, client], pull(scope, cursor, client)[:reset]] }
      expect(resets).to eq([[[own, old_client], true], [[own, new_client], false],
                            [[shared, old_client], true], [[shared, new_client], false]].to_h
                          )
    end

    it "[SYNC-G-805] resets a client again after a lost answer, and once it has the reset's cursor, no more" do
      cursor = pull(shared, nil, old_client)[:to]
      described_class.protocol(3)

      lost = pull(shared, cursor, old_client)
      again = pull(shared, cursor, old_client)
      after = pull(shared, again[:to], old_client)

      expect([lost[:reset], lost[:resetCause], again[:reset], after[:reset]]).to eq([true, "client", true, false])
      expect(pull(shared, after[:to], old_client)[:reset]).to be(false)
    end

    # They share a client id, and are poked one after the other
    it "[SYNC-G-805] resets each tab of a client once" do
      tabs = Array.new(2) { pull(shared, nil, old_client)[:to] }
      described_class.protocol(3)

      rounds = Array.new(3) do
        answers = tabs.map { |cursor| pull(shared, cursor, old_client) }
        tabs = answers.map { |answer| answer[:to] }
        answers.map { |answer| answer[:reset] }
      end

      expect(rounds).to eq([[true, true], [false, false], [false, false]])
    end

    # A tab can be frozen or offline while another has its reset
    it "[SYNC-G-805] resets a tab that pulls after another tab of its client is done" do
      cursor = pull(shared, nil, old_client)[:to]
      described_class.protocol(3)
      other_tab = pull(shared, cursor, old_client)
      pull(shared, other_tab[:to], old_client)

      late = pull(shared, cursor, old_client)

      expect(late).to include(reset: true, resetCause: "client")
      expect([late, other_tab].map { |answer| pull(shared, answer[:to], old_client)[:reset] }).to eq([false, false])
    end

    # The time is spread at random, so two tabs can get the same one
    it "[SYNC-G-805] resets a tab whose next full sync is due when that of another tab's reset is" do
      allow(Sync::Pull).to receive(:rand).and_return(0.5)
      now = Time.now
      cursor = pull(shared, nil, old_client, now: now)[:to]
      described_class.protocol(3)
      pull(shared, nil, old_client, now: now)

      expect(pull(shared, cursor, old_client)[:reset]).to be(true)
    end

    it "[SYNC-G-805] resets a client in one scope while its reset of another is still due" do
      cursor = pull(own, nil, old_client)[:to]
      described_class.protocol(3)

      pull(shared, nil, old_client)

      expect(pull(own, cursor, old_client)[:reset]).to be(true)
    end

    # The daily full sync covers those from before a reset, so pruning the
    # reset after a day loses nothing
    it "[SYNC-G-805] resets every cursor from before the reset once it is a day old" do
      allow(Sync::Pull).to receive(:rand).and_return(0)
      cursor = pull(shared, nil, old_client)[:to]
      described_class.protocol(3)
      marked_at = DB[:sync_client_resets].where(scope: shared).get(:created_at)
      DB[:sync_client_resets].delete

      expect(pull(shared, cursor, old_client, now: marked_at + (24 * 60 * 60))[:reset]).to be(true)
    end

    # They have no time of their last full sync
    it "[SYNC-G-805] resets a cursor of version 2 when a reset is due, and only then" do
      fields = Sync::Cursor.decode(pull(shared, nil, old_client)[:to])
      payload = [2, shared, fields.epoch, fields.seq, fields.full_due_at.to_i, fields.policies]
      cursor = Base64.urlsafe_encode64(payload.to_json, padding: false)
      caught_up = pull(shared, cursor, old_client)
      described_class.protocol(3)

      expect(caught_up[:reset]).to be(false)
      expect(pull(shared, caught_up[:to], old_client)).to include(reset: true, resetCause: "client")
    end

    it "[SYNC-G-805] resets a client once that comes back when the full sync of its lost answer is due" do
      cursor = pull(shared, nil, old_client)[:to]
      described_class.protocol(3)
      lost = pull(shared, cursor, old_client)
      back = Sync::Cursor.decode(lost[:to]).full_due_at

      again = pull(shared, cursor, old_client, now: back)

      expect(again[:reset]).to be(true)
      expect(pull(shared, again[:to], old_client, now: back)[:reset]).to be(false)
    end

    it "[SYNC-G-805] counts a reset for another reason as the due one" do
      described_class.protocol(3)

      first = pull(shared, nil, old_client)

      expect(first[:resetCause]).to eq("none")
      expect(pull(shared, first[:to], old_client)[:reset]).to be(false)
    end

    it "[SYNC-G-805] resets a client marked again while its reset is unacknowledged" do
      cursor = pull(shared, nil, old_client)[:to]
      described_class.protocol(3)
      reset = pull(shared, cursor, old_client)
      described_class.protocol(3)

      expect(pull(shared, reset[:to], old_client)[:reset]).to be(true)
    end

    # Clients on generated versions, some answers lost: exactly the clients
    # on the version reset, each until it holds its reset's cursor
    it "[SYNC-G-805 property] resets exactly the clients on the version, until each has its reset" do
      SyncProperty.assert(Pbt.array(Pbt.tuple(Pbt.integer(min: 3, max: 5), Pbt.integer(min: 0, max: 2)), min: 1, max: 5),
                          num_runs: 30
                         ) do |clients|
        DB[:sync_client_resets].delete
        ids = clients.map do |(version, _lost)|
          id = SecureRandom.uuid
          Sync::ClientVersion.record(client_id: id, user_id: user[:id], protocol_version: version)
          id
        end
        cursors = ids.map { |id| pull(shared, nil, id)[:to] }
        described_class.protocol(4)

        resets = clients.zip(ids, cursors).map do |(_version, lost), id, cursor|
          answers = Array.new(lost + 1) { pull(shared, cursor, id) }
          answers.map { |answer| answer[:reset] } + [pull(shared, answers.last[:to], id)[:reset]]
        end

        expected = clients.map { |(version, lost)| Array.new(lost + 1, version == 4) + [false] }
        expect(resets).to eq(expected)
      end
    end

    it "[SYNC-G-805] keeps the resets due to clients on other versions" do
      new_cursor = pull(shared, nil, new_client)[:to]
      described_class.protocol(4)

      described_class.protocol(3)

      expect(pull(shared, new_cursor, new_client)[:reset]).to be(true)
    end

    it "[SYNC-G-805] resets each client of a version until that client has its reset" do
      other_client = SecureRandom.uuid
      Sync::ClientVersion.record(client_id: other_client, user_id: user[:id], protocol_version: 3)
      cursor = pull(shared, nil, other_client)[:to]
      described_class.protocol(3)
      first = pull(shared, nil, old_client)

      pull(shared, first[:to], old_client)

      expect(pull(shared, cursor, other_client)[:reset]).to be(true)
    end

    it "pokes each scope its clients sync, once" do
      Sync::ClientVersion.record(client_id: SecureRandom.uuid, user_id: user[:id], protocol_version: 3)
      pokes = []
      allow(DB).to receive(:notify) { |_channel, payload:| pokes << payload }

      described_class.protocol(3)

      expect(pokes).to contain_exactly(own, shared)
    end

    it "selects nobody for a version no client is on" do
      expect(described_class.protocol(2)).to eq([])
      expect(DB[:sync_client_resets].count).to eq(0)
    end

    it "records the version a client last connected with, and not for another user's client" do
      Sync::ClientVersion.record(client_id: old_client, user_id: user[:id], protocol_version: 4)
      Sync::ClientVersion.record(client_id: new_client, user_id: TestFactories.user[:id], protocol_version: 3)
      Sync::ClientVersion.record(client_id: "not-a-uuid", user_id: user[:id], protocol_version: 3)

      expect(DB[:sync_clients].order(:protocol_version).select_map(%i[client_id user_id protocol_version]))
        .to contain_exactly([old_client, user[:id], 4], [new_client, user[:id], 4])
    end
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
