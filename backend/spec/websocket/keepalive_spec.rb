# frozen_string_literal: true

require "spec_helper"

RSpec.describe Websocket::Keepalive do
  describe "constants" do
    it "has a 30 second ping interval" do
      expect(described_class::PING_INTERVAL).to eq(30)
    end

    it "has a 90 second idle timeout" do
      expect(described_class::IDLE_TIMEOUT).to eq(90)
    end
  end

  describe ".tick" do
    let(:manager) { instance_double(Websocket::ConnectionManager, close_ended_sessions: 0, touch_sessions: nil, ping_all: 0) }

    # Pings can take up to their 30-second deadline
    it "closes the connections of ended sessions before it pings" do
      described_class.tick(manager)

      expect(manager).to have_received(:close_ended_sessions).ordered
      expect(manager).to have_received(:ping_all).ordered
    end

    # Pinging also prunes the connections that stopped responding
    it "counts the sessions as active after it pruned, so a device that's gone isn't" do
      described_class.tick(manager)

      expect(manager).to have_received(:ping_all).ordered
      expect(manager).to have_received(:touch_sessions).ordered
    end

    it "logs how many connections of ended sessions it closed" do
      allow(manager).to receive(:close_ended_sessions).and_return(1)
      allow(APP_LOGGER).to receive(:info)

      described_class.tick(manager)

      expect(APP_LOGGER).to have_received(:info) do |&block|
        expect(block.call).to eq("[Keepalive] Closed 1 connections of ended sessions")
      end
    end

    it "says nothing when no session ended" do
      allow(APP_LOGGER).to receive(:info)

      described_class.tick(manager)

      expect(APP_LOGGER).not_to have_received(:info)
    end

    it "still pings when the sessions can't be checked" do
      allow(manager).to receive(:close_ended_sessions).and_raise(Sequel::DatabaseError, "gone")
      allow(APP_LOGGER).to receive(:error)

      described_class.tick(manager)

      expect(manager).to have_received(:ping_all)
      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to eq("[Keepalive] Error checking sessions: gone")
      end
    end

    it "carries on when the activity can't be stored" do
      allow(manager).to receive(:touch_sessions).and_raise(Sequel::DatabaseError, "gone")
      allow(APP_LOGGER).to receive(:error)

      described_class.tick(manager)

      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to eq("[Keepalive] Error storing activity: gone")
      end
    end

    # Async::Stop is how the worker cancels this fiber on shutdown
    it "stops, without pinging, when it is cancelled while checking sessions" do
      allow(manager).to receive(:close_ended_sessions).and_raise(Async::Stop)

      expect { described_class.tick(manager) }.to raise_error(Async::Stop)
      expect(manager).not_to have_received(:ping_all)
    end

    it "asks the connection manager to ping all and prune at the configured idle timeout" do
      allow(manager).to receive(:ping_all).and_return(0)

      described_class.tick(manager)

      expect(manager).to have_received(:ping_all).with(idle_timeout: described_class::IDLE_TIMEOUT)
    end

    it "swallows errors from the connection manager so the run loop keeps going" do
      allow(manager).to receive(:ping_all).and_raise(StandardError, "boom")
      allow(APP_LOGGER).to receive(:error)

      expect { described_class.tick(manager) }.not_to raise_error
      expect(APP_LOGGER).to have_received(:error) do |&block|
        expect(block.call).to eq("[Keepalive] Error during ping: boom")
      end
    end

    # Async::Stop is how the worker cancels this fiber on shutdown
    it "lets an exception that isn't an error through" do
      allow(manager).to receive(:ping_all).and_raise(Async::Stop)

      expect { described_class.tick(manager) }.to raise_error(Async::Stop)
    end

    it "logs how many connections it pruned" do
      allow(manager).to receive(:ping_all).and_return(1)
      allow(APP_LOGGER).to receive(:debug)

      described_class.tick(manager)

      expect(APP_LOGGER).to have_received(:debug) do |&block|
        expect(block.call).to eq("[Keepalive] Pruned 1 stale connections")
      end
    end

    it "logs nothing when it pruned none" do
      allow(manager).to receive(:ping_all).and_return(0)
      allow(APP_LOGGER).to receive(:debug)

      described_class.tick(manager)

      expect(APP_LOGGER).not_to have_received(:debug)
    end

    it "pings the worker's connections by default" do
      allow(Websocket::ConnectionManager.instance).to receive(:ping_all).and_return(0)

      described_class.tick

      expect(Websocket::ConnectionManager.instance).to have_received(:ping_all)
    end
  end

  describe ".run" do
    let(:manager) { instance_double(Websocket::ConnectionManager, ping_all: 0) }

    # Lets the loop sleep `times` times, then ends it: `loop` stops on
    # StopIteration
    def sleep_times(times)
      slept = 0
      allow(described_class).to receive(:sleep) do
        slept += 1
        raise StopIteration if slept > times
      end
    end

    it "pings once per interval, after sleeping through it" do
      steps = []
      # Each ends the loop after a few turns, so a loop missing the other
      # fails instead of running forever
      allow(described_class).to receive(:sleep) do |seconds|
        steps << [:sleep, seconds]
        raise StopIteration if steps.length > 4
      end
      allow(described_class).to receive(:tick) do |connections|
        steps << [:tick, connections]
        raise StopIteration if steps.length >= 4
      end

      described_class.run(connections: manager)

      interval = described_class::PING_INTERVAL
      expect(steps).to eq([[:sleep, interval], [:tick, manager], [:sleep, interval], [:tick, manager]])
    end

    it "says when it starts, with its timings" do
      sleep_times(0)
      allow(APP_LOGGER).to receive(:info)

      described_class.run(connections: manager)

      expect(APP_LOGGER).to have_received(:info) do |&block|
        expect(block.call).to eq("[Keepalive] Started (interval=30s, idle_timeout=90s)")
      end
    end

    it "pings the worker's connections by default" do
      sleep_times(1)
      allow(described_class).to receive(:tick)

      described_class.run

      expect(described_class).to have_received(:tick).with(Websocket::ConnectionManager.instance)
    end
  end
end
