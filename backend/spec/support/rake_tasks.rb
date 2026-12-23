# frozen_string_literal: true

require "rake"

RSpec.shared_context "with rake tasks" do
  let(:rake) do
    app = Rake::Application.new
    Rake.application = app
    load File.expand_path("../../Rakefile", __dir__)
    app
  end

  # The Rakefile reloads APP_CONFIG, which would undo an APP_CONFIG.with that
  # an example puts around its first use.
  before { rake }

  after do
    Rake.application = Rake::Application.new
  end
end
