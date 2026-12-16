# frozen_string_literal: true

require "spec_helper"

RSpec.describe Websocket::Listener do
  let(:manager) { instance_double(Websocket::ConnectionManager) }

  describe ".route" do
    it "hands change-log pokes to the SyncPoker" do
      allow(Websocket::SyncPoker).to receive(:poke)

      described_class.route(Websocket::SyncPoker::CHANNEL, "workspace:abc", Websocket::ConnectionManager.instance)

      expect(Websocket::SyncPoker).to have_received(:poke).with("workspace:abc", Websocket::ConnectionManager.instance)
    end
  end

  describe ".run" do
    let(:task) { instance_double(Async::Task) }
    let(:logged) { [] }

    before do
      allow(Async::Task).to receive(:current).and_return(task)
      allow(APP_LOGGER).to receive(:error) { |&block| logged << [:error, block.call] }
      allow(APP_LOGGER).to receive(:info) { |&block| logged << [:info, block.call] }
    end

    # Fails `times` times with the error, then ends the loop the way
    # shutdown does, so a loop missing its sleep or its listen still ends
    def fail_then_stop(error, times: 1)
      attempts = 0
      allow(task).to receive(:sleep)
      allow(described_class).to receive(:listen_once) do
        attempts += 1
        raise Async::Stop if attempts > times

        raise error
      end
    end

    def run(**)
      expect { described_class.run(**) }.to raise_error(Async::Stop)
    end

    def failure(message, backtrace)
      error = StandardError.new(message)
      allow(error).to receive(:backtrace).and_return(backtrace)
      error
    end

    it "listens again a second after the connection fails, saying why" do
      frames = (1..6).map { |frame| "app.rb:#{frame}" }
      fail_then_stop(failure("gone", frames), times: 2)

      run(connections: manager)

      expect(described_class).to have_received(:listen_once).with(manager).exactly(3).times
      expect(task).to have_received(:sleep).with(1).twice
      expect(logged.first(2)).to eq([
                                      [:error, "[Listener] Error: StandardError: gone\napp.rb:1\napp.rb:2\napp.rb:3\napp.rb:4\napp.rb:5"],
                                      [:info, "[Listener] Retrying in 1s"]
                                    ]
                                   )
    end

    it "logs a failure that has no backtrace" do
      fail_then_stop(failure("gone", nil))

      run(connections: manager)

      expect(logged.first).to eq([:error, "[Listener] Error: StandardError: gone\n"])
    end

    it "listens for the worker's connections by default" do
      fail_then_stop(StandardError.new)

      run

      expect(described_class).to have_received(:listen_once).with(Websocket::ConnectionManager.instance).twice
    end

    # Async::Stop is how the worker cancels this fiber on shutdown
    it "lets an exception that isn't an error through" do
      allow(described_class).to receive(:listen_once).and_raise(Async::Stop)

      expect { described_class.run(connections: manager) }.to raise_error(Async::Stop)
    end
  end

  describe "listening" do
    it "routes each poke on the change log's channel, for as long as the connection lasts" do
      allow(APP_LOGGER).to receive(:info)
      allow(DB).to receive(:listen).and_yield(Websocket::SyncPoker::CHANNEL, 42, "workspace:abc")
      allow(described_class).to receive(:route)

      described_class.send(:listen_once, manager)

      expect(DB).to have_received(:listen).with(Websocket::SyncPoker::CHANNEL, loop: true)
      expect(described_class).to have_received(:route).with(Websocket::SyncPoker::CHANNEL, "workspace:abc", manager)
      expect(APP_LOGGER).to have_received(:info) do |&block|
        expect(block.call).to eq("[Listener] Listening on sync_changes")
      end
    end

    it "keeps it to itself" do
      expect(described_class).not_to respond_to(:listen_once)
    end
  end
end
