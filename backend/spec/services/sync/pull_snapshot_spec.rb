# frozen_string_literal: true

require "spec_helper"

# A commit from another connection lands while a pull reads. Outside a
# transaction (committed: true), so the pull's own transaction sets its
# isolation and the other connection's rows are really committed.
RSpec.describe Sync::Pull, :committed do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:scope) { "workspace:#{workspace[:id]}" }

  before { TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin") }

  def pull(cursor)
    described_class.call(scope: scope, cursor: cursor, user_id: user[:id], client_id: nil, verify: false, now: Time.now).value!
  end

  def ids(message)
    message[:objects].map { |object| object[:id] }
  end

  # Commits a list and an item in it from another connection
  def commit_elsewhere
    made = {}
    Thread.new do
      made[:list] = TestFactories.task_list(workspace: workspace, user: user)
      made[:item] = TestFactories.task_item(task_list: made[:list], user: user)
    end.join
    made
  end

  def commit_elsewhere_once(made)
    lambda do |original, *args, **kwargs|
      if made.empty?
        made.merge!(commit_elsewhere)
      end
      original.call(*args, **kwargs)
    end
  end

  it "[SYNC-G-311] [SYNC-G-307] holds a reset to one point, whatever commits while it reads" do
    made = {}
    first_read = Object.const_get(ObjectRegistry::TYPES.find(&:workspace_audience?).model)
    allow(first_read).to receive(:changed_since).and_wrap_original(&commit_elsewhere_once(made))

    reset = pull(nil)
    expect(ids(reset)).not_to include(made[:list][:id].to_s, made[:item][:id].to_s)

    expect(ids(pull(reset[:to]))).to include(made[:list][:id].to_s, made[:item][:id].to_s)
  end

  it "[SYNC-G-311] [SYNC-G-307] holds a catch-up to one point, whatever commits while it reads" do
    cursor = pull(nil)[:to]
    made = {}
    allow(Sync::ChangeLog).to receive(:catch_up).and_wrap_original(&commit_elsewhere_once(made))

    caught_up = pull(cursor)
    expect(ids(caught_up)).not_to include(made[:list][:id].to_s, made[:item][:id].to_s)
    expect(caught_up[:to]).to eq(cursor)

    expect(ids(pull(caught_up[:to]))).to include(made[:list][:id].to_s, made[:item][:id].to_s)
  end
end
