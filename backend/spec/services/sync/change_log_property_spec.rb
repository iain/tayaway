# frozen_string_literal: true

require "spec_helper"
require "pbt"

RSpec.describe Sync::ChangeLog do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }
  let(:membership) { WorkspaceMembership.find_by_workspace_and_user(workspace[:id], user[:id]) }
  let(:scope) { "workspace:#{workspace[:id]}" }
  let(:name_gen) { Pbt.printable_ascii_string(min: 1, max: 40) }
  let(:step_gen) do
    Pbt.one_of(
      Pbt.tuple(Pbt.constant(:create), name_gen),
      Pbt.tuple(Pbt.constant(:rename), Pbt.nat(max: 20), name_gen),
      Pbt.tuple(Pbt.constant(:delete), Pbt.nat(max: 20)),
      Pbt.tuple(Pbt.constant(:client_syncs))
    )
  end

  before do
    DB.run("SET CONSTRAINTS ALL IMMEDIATE")
    TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
  end

  def head
    DB[:sync_scopes].where(scope: scope).get(:seq) || 0
  end

  def lists_now
    DB[:task_lists].where(workspace_id: workspace[:id]).to_h { |row| [row[:id].to_s, row[:name]] }
  end

  def run_step(step)
    existing = DB[:task_lists].where(workspace_id: workspace[:id]).order(:id).select_map(:id)
    kind = step[0]
    if kind == :create
      TestFactories.task_list(workspace: workspace, user: user, name: step[1])
    elsif existing.any? && kind == :rename
      DB[:task_lists].where(id: existing[step[1] % existing.size]).update(name: step[2])
    elsif existing.any? && kind == :delete
      DB[:task_lists].where(id: existing[step[1] % existing.size]).delete
    end
  end

  # pbt has no per-run hook, so each run rolls back to its own savepoint
  it "[SYNC-G-315 property] a client at any cursor reaches the server's state through catch-up" do
    Pbt.assert(num_runs: 100) do
      Pbt.property(Pbt.array(step_gen, max: 12)) do |steps|
        DB.transaction(savepoint: true, rollback: :always) do
          client = { cursor: head, lists: lists_now }
          steps.each do |step|
            if step[0] == :client_syncs
              client = { cursor: head, lists: lists_now }
            else
              run_step(step)
            end
          end

          result = described_class.catch_up(scope: scope, after: client[:cursor], membership: membership)

          state = client[:lists].dup
          result[:objects].select { |o| o[:objectType] == "taskList" }.each { |o| state[o[:id]] = o[:name] }
          result[:deleted].select { |d| d[:objectType] == "taskList" }.each { |d| state.delete(d[:id]) }
          expect(state).to eq(lists_now)
        end
      end
    end
  end
end
