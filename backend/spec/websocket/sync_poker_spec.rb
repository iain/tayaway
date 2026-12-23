# frozen_string_literal: true

require "spec_helper"

RSpec.describe Websocket::SyncPoker do
  let(:manager) { instance_double(Websocket::ConnectionManager) }

  before { allow(described_class).to receive(:deliver) }

  def after_the_debounce
    sleep(described_class::DEBOUNCE * 2)
  end

  it "listens on the change log's channel, and waits 50 ms for more pokes" do
    expect([described_class::CHANNEL, described_class::DEBOUNCE]).to eq(["sync_changes", 0.05])
  end

  it "delivers a burst of pokes for one scope once, after the debounce" do
    Sync do
      3.times { described_class.poke("workspace:a", manager) }
      expect(described_class).not_to have_received(:deliver)

      after_the_debounce

      expect(described_class).to have_received(:deliver).with("workspace:a", manager).once
    end
  end

  it "delivers each scope's pokes separately" do
    Sync do
      described_class.poke("workspace:a", manager)
      described_class.poke("workspace:b", manager)
      after_the_debounce

      expect(described_class).to have_received(:deliver).with("workspace:a", manager)
      expect(described_class).to have_received(:deliver).with("workspace:b", manager)
    end
  end

  describe ".deliver" do
    before { allow(described_class).to receive(:deliver).and_call_original }

    it "still pulls for the other connections when one connection's pull raises" do
      allow(manager).to receive(:pullers_for).with("workspace:a").and_return(%w[c1 c2])
      allow(Websocket::PullDelivery).to receive(:poke).with(manager, "c1", "workspace:a", anything).and_raise("boom")
      allow(Websocket::PullDelivery).to receive(:poke).with(manager, "c2", "workspace:a", anything)

      described_class.deliver("workspace:a", manager)

      expect(Websocket::PullDelivery).to have_received(:poke).with(manager, "c2", "workspace:a", anything)
    end
  end

  it "delivers a poke that comes after the debounce again" do
    Sync do
      described_class.poke("workspace:a", manager)
      after_the_debounce
      described_class.poke("workspace:a", manager)
      after_the_debounce

      expect(described_class).to have_received(:deliver).with("workspace:a", manager).twice
    end
  end
end
