# frozen_string_literal: true

require "async/semaphore"

module Websocket
  # Says when the pokes of one scope may query the database: for one
  # connection at a time, and only while it has one of the slots that the
  # worker's scopes share. Since a scope waits for one slot at a time, a busy
  # scope can't keep the others from theirs.
  class PokeTurns
    # slots: a semaphore
    def initialize(slots)
      @slots = slots
      @turn = Async::Semaphore.new(1)
      @waiting = Set.new
    end

    # Runs the block for a connection, with a proc to call right before it
    # reads. Does nothing for a connection that has yet to read for an earlier
    # poke: it will read the change of this one too.
    def join(connection_id)
      if @waiting.add?(connection_id)
        waiting = true
        stop_waiting = proc do
          if waiting
            waiting = false
            @waiting.delete(connection_id)
          end
        end
        begin
          yield(stop_waiting)
        ensure
          stop_waiting.call
        end
      end
    end

    def acquire
      @turn.acquire
      begin
        @slots.acquire
      rescue Exception # rubocop:disable Lint/RescueException -- stopping a fiber isn't a StandardError
        @turn.release
        raise
      end
    end

    def release
      @slots.release
      @turn.release
    end

    def idle?
      @waiting.empty? && @turn.empty?
    end
  end
end
