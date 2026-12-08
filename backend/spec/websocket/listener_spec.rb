# frozen_string_literal: true

require "spec_helper"

RSpec.describe Websocket::Listener do
  describe ".route" do
    it "hands change-log pokes to the SyncPoker" do
      allow(Websocket::SyncPoker).to receive(:poke)

      described_class.route(Websocket::SyncPoker::CHANNEL, "workspace:abc", Websocket::ConnectionManager.instance)

      expect(Websocket::SyncPoker).to have_received(:poke).with("workspace:abc", Websocket::ConnectionManager.instance)
    end
  end
end
