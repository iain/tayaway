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

  context "with a database that is ahead of the migration files" do
    let(:newer) { DB[:schema_info].get(:version) + 1 }

    before { DB[:schema_info].update(version: newer) }

    it "succeeds in production, where a rollback causes it" do
      allow(APP_CONFIG).to receive(:production?).and_return(true)

      expect { rake["db:migrate"].invoke }.to output(/Skipping migrations/).to_stderr
      expect(DB[:schema_info].get(:version)).to eq(newer)
    end

    it "fails elsewhere, where another branch's migrations cause it" do
      expect { rake["db:migrate"].invoke }.to raise_error(Sequel::Migrator::Error, /Missing migration version/)
    end
  end
end
