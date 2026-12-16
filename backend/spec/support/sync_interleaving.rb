# frozen_string_literal: true

# Runs writers on their own database connections, one stretch at a time, in
# the order a test gives, for races between transactions (SYNC-G-302,
# doc/sync/test-framework.md). A writer calls `pause` wherever another may
# run, and a transaction it has open stays open across the pause.
#
# Examples using it need `committed: true`: other connections can't see the
# rows of the example's own cleaner transaction.
class SyncInterleaving
  # writers: name => block, called with the writer to pause on
  def initialize(**writers)
    @writers = writers.transform_values { |block| Writer.new(block) }
  end

  # Runs the writer to its next pause. A writer waiting on another's lock
  # counts as paused there.
  def advance(name)
    @writers.fetch(name).advance
  end

  # Runs every writer to its end, so every transaction has committed or
  # failed
  def finish
    until @writers.values.all?(&:finished?)
      @writers.each_value(&:advance)
    end
  end

  # One writer's thread, which holds its own connection throughout
  class Writer
    def initialize(block)
      @resume = Thread::Queue.new
      @stopped = Thread::Queue.new
      @state = :paused
      @thread = Thread.new do
        DB.synchronize do
          @stopped << DB.get(Sequel.function(:pg_backend_pid))
          @resume.pop
          block.call(self)
        end
        @stopped << :finished
      rescue StandardError => e
        @stopped << e
      end
      @pid = @stopped.pop
    end

    def pause
      @stopped << :paused
      @resume.pop
    end

    def finished?
      @state == :finished
    end

    def advance
      if @state == :paused
        @resume << true
        @state = :running
      end
      if @state == :running
        settle
      end
    end

    private

    # Waits until the writer pauses, finishes, fails or waits on a lock
    def settle
      outcome = nil
      until outcome || waiting_on_lock?
        outcome = @stopped.pop(timeout: 0.005)
      end
      if outcome.is_a?(Exception)
        @state = :finished
        raise outcome
      elsif outcome == :finished
        @state = :finished
        @thread.join
      elsif outcome == :paused
        @state = :paused
      end
    end

    def waiting_on_lock?
      DB[:pg_stat_activity].where(pid: @pid).get(:wait_event_type) == "Lock"
    end
  end
end

RSpec.configure do |config|
  config.around(:each, :committed) do |example|
    cleaner = DatabaseCleaner[:sequel, db: DB]
    cleaner.strategy = :truncation
    example.run
  ensure
    cleaner.strategy = :transaction
  end
end
