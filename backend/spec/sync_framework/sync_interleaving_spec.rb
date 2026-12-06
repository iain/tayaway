# frozen_string_literal: true

require "spec_helper"

RSpec.describe SyncInterleaving, :committed do
  let(:workspace) { TestFactories.workspace }
  let(:user) { TestFactories.user }

  def list_names
    DB[:task_lists].where(workspace_id: workspace[:id]).order(:name).select_map(:name)
  end

  it "keeps a paused writer's transaction open, so its writes are invisible until it ends" do
    interleaving = described_class.new(
      writer: lambda { |writer|
        DB.transaction do
          TestFactories.task_list(workspace: workspace, user: user, name: "Late")
          writer.pause
        end
      }
    )

    interleaving.advance(:writer)
    seen_while_open = list_names
    interleaving.finish

    expect(seen_while_open).to eq([])
    expect(list_names).to eq(["Late"])
  end

  it "commits in the order it is told, whatever order the transactions began in" do
    list = TestFactories.task_list(workspace: workspace, user: user, name: "Start")
    rename = lambda do |name|
      lambda do |writer|
        DB.transaction do
          writer.pause
          DB[:task_lists].where(id: list[:id]).update(name: name)
        end
      end
    end
    interleaving = described_class.new(first: rename.call("First"), second: rename.call("Second"))

    interleaving.advance(:first)
    interleaving.advance(:second)
    interleaving.advance(:second)
    interleaving.advance(:first)
    interleaving.finish

    expect(list_names).to eq(["First"])
  end

  it "moves on from a writer waiting on another's lock, and lets it finish later" do
    list = TestFactories.task_list(workspace: workspace, user: user, name: "Start")
    interleaving = described_class.new(
      holder: lambda { |writer|
        DB.transaction do
          DB[:task_lists].where(id: list[:id]).update(name: "Held")
          writer.pause
        end
      },
      waiter: lambda { |_writer|
        DB.transaction { DB[:task_lists].where(id: list[:id]).update(name: "Waited") }
      }
    )

    interleaving.advance(:holder)
    interleaving.advance(:waiter)
    interleaving.finish

    expect(list_names).to eq(["Waited"])
  end

  it "raises a writer's error in the test" do
    interleaving = described_class.new(failing: ->(_writer) { raise ArgumentError, "broken writer" })

    expect { interleaving.advance(:failing) }.to raise_error(ArgumentError, "broken writer")
  end
end
