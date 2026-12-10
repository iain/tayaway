# frozen_string_literal: true

require "spec_helper"

# Clients keep a copy only when its updatedAt is newer. A mutation runs in
# one transaction and can wait on a row lock, so a write stamped with the
# transaction's start time can commit after a newer-looking one and be
# dropped by every client that already has that one.
RSpec.describe "updated_at ordering" do
  it "stamps a change with when it was written, not when its transaction began" do
    user = TestFactories.user
    workspace = TestFactories.workspace
    event = TestFactories.event(workspace: workspace, user: user)
    started = DB.get(Sequel.function(:now))
    sleep 0.01

    DB[:events].where(id: event[:id]).update(name: "Later")

    expect(DB[:events].where(id: event[:id]).get(:updated_at)).to be > started
  end
end
