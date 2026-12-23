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

    # Runs the block with a connection's Turn. Does nothing for a connection
    # that has yet to read for an earlier poke: it will read the change of
    # this one too.
    def join(connection_id)
      if @waiting.add?(connection_id)
        turn = Turn.new(self, connection_id)
        begin
          yield(turn)
        ensure
          turn.stop_waiting
        end
      end
    end

    def stop_waiting(connection_id)
      @waiting.delete(connection_id)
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

    # Giving back the slot runs the next scope at once, which can stop this fiber
    def release
      @slots.release
    ensure
      @turn.release
    end

    def idle?
      @waiting.empty? && @turn.empty?
    end

    # One connection's turn, for one poke. It can release and stop waiting
    # early, and does both again when the poke ends. Another connection may
    # have the turn by then, or a later poke of this one may be waiting, so
    # the second time must do nothing.
    class Turn
      def initialize(turns, connection_id)
        @turns = turns
        @connection_id = connection_id
        @waiting = true
        @held = false
      end

      def acquire
        @turns.acquire
        @held = true
      end

      def release
        if @held
          @held = false
          @turns.release
        end
      end

      # For right before it reads: the read misses the change of a later poke
      def stop_waiting
        if @waiting
          @waiting = false
          @turns.stop_waiting(@connection_id)
        end
      end
    end
  end
end
