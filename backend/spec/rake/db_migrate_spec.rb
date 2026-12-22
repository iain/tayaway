# frozen_string_literal: true

require "spec_helper"
require "rake"

RSpec.describe "rake db:migrate", :silence_stdout do
  let(:rake) do
    app = Rake::Application.new
    Rake.application = app
    load File.expand_path("../../Rakefile", __dir__)
    app
  end

  after do
    Rake.application = Rake::Application.new
  end

  it "succeeds on a database that a newer release has migrated" do
    newer = DB[:schema_info].get(:version) + 1
    DB[:schema_info].update(version: newer)

    expect { rake["db:migrate"].invoke }.to output(/Skipping migrations/).to_stderr
    expect(DB[:schema_info].get(:version)).to eq(newer)
  end
end
