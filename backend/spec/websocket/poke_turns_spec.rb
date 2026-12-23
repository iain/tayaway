# frozen_string_literal: true

require "spec_helper"

# How pokes use it is in pull_delivery_spec.rb
RSpec.describe Websocket::PokeTurns do
  it "gives up the scope's turn when it is stopped while waiting for a slot" do
    Sync do |task|
      slots = Async::Semaphore.new(1)
      slots.acquire
      turns = described_class.new(slots)
      stopped = task.async { turns.acquire }
      stopped.stop
      expect(turns).to be_idle

      slots.release
      task.with_timeout(2) { turns.acquire }

      expect(slots.count).to eq(1)
    end
  end

  # Giving back the slot lets the next scope run at once
  it "gives up the scope's turn when it is stopped while giving back its slot" do
    Sync do |task|
      slots = Async::Semaphore.new(1)
      turns = described_class.new(slots)
      finish = Async::Promise.new
      releasing = task.async do
        turns.acquire
        finish.wait
        turns.release
      end
      task.async do
        slots.acquire
        releasing.stop
      end

      finish.resolve(true)
      releasing.wait

      expect(turns).to be_idle
    end
  end
end
