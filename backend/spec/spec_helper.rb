# frozen_string_literal: true

require "tmpdir"

ENV["MISE_ENV"] = "test"
# Specs that write static files must not touch frontend/dist, the default,
# which the e2e preview server serves while the specs run beside it
ENV["STATIC_DIR"] ||= File.join(Dir.tmpdir, "tayaway-spec-static-#{Process.pid}")

module Warning
  def self.warn(msg, **)
    super unless msg.include?("redefining 'object_id'")
  end
end

require_relative "../config/environment"
require_relative "support/test_database_guard"
TestDatabaseGuard.enforce!(DB.opts[:database])

require "rack/test"
require "database_cleaner/sequel"
require_relative "support/test_factories"
Dir[File.expand_path("support/**/*.rb", __dir__)].each { |f| require f }

RSpec.configure do |config|
  config.include Rack::Test::Methods

  config.expect_with :rspec do |expectations|
    expectations.include_chain_clauses_in_custom_matcher_descriptions = true
  end

  config.mock_with :rspec do |mocks|
    mocks.verify_partial_doubles = true
  end

  config.shared_context_metadata_behavior = :apply_to_host_groups
  config.filter_run_when_matching :focus
  config.example_status_persistence_file_path = "spec/examples.txt"
  config.disable_monkey_patching!
  config.warnings = true
  config.order = :random
  Kernel.srand config.seed

  # Rack::Test requests advertise a supported protocol version by default,
  # like any real client build — otherwise every route spec would trip the
  # 426 gate now that MIN_SUPPORTED_VERSION has moved past 0. A spec that
  # needs a versionless request (the gate specs) passes the env key
  # explicitly with a nil value: `get "/x", {}, { "HTTP_X_CLIENT_VERSION" => nil }`.
  define_method(:app) do
    inner = App.freeze.app
    lambda do |env|
      unless env.key?("HTTP_X_CLIENT_VERSION")
        env["HTTP_X_CLIENT_VERSION"] = ClientProtocol::MIN_SUPPORTED_VERSION.to_s
      end
      inner.call(env)
    end
  end

  # Scope the cleaner to the Postgres DB explicitly: with a bare
  # DatabaseCleaner[:sequel] it manages every Sequel::DATABASES entry, and
  # the admin store's lazily-connected SQLite DB appearing mid-suite
  # desyncs its per-database transaction bookkeeping. The admin store is
  # wiped separately (spec/support/admin_state.rb).
  # A mutation run starts one RSpec run per mutant, and a truncation each
  # costs a second; it truncates once beforehand instead (backend:mutation)
  config.before(:suite) do
    DatabaseCleaner[:sequel, db: DB].strategy = :transaction
    if ENV["MUTATION_RUN"].nil?
      DatabaseCleaner[:sequel, db: DB].clean_with(:truncation)
    end
  end

  config.before do
    TestFactories.reset_sequences!
    Mail::TestMailer.deliveries.clear
  end

  config.around do |example|
    DatabaseCleaner[:sequel, db: DB].cleaning do
      example.run
    end
  end

  config.around(:each, :silence_stdout) do |example|
    original = $stdout
    $stdout = StringIO.new
    begin
      example.run
    ensure
      $stdout = original
    end
  end
end
