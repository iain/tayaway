# frozen_string_literal: true

require "spec_helper"
require "tmpdir"

RSpec.describe Migrations do
  let(:db) { Sequel.sqlite }
  let(:directory) { Dir.mktmpdir }

  before do
    write_migration(1, :events)
    write_migration(2, :tasks)
  end

  after do
    db.disconnect
    FileUtils.remove_entry(directory)
  end

  def write_migration(number, table)
    File.write(File.join(directory, format("%03d_create_%s.rb", number, table)), <<~RUBY)
      Sequel.migration do
        up { create_table(:#{table}) { primary_key :id } }
        down { drop_table(:#{table}) }
      end
    RUBY
  end

  def remove_migration(number)
    File.delete(*Dir.glob(File.join(directory, format("%03d_*.rb", number))))
  end

  def version = db[:schema_info].get(:version)

  it "runs the migrations the database doesn't have yet" do
    described_class.run(db, directory)
    write_migration(3, :votes)

    described_class.run(db, directory)

    expect(db.tables).to include(:events, :tasks, :votes)
    expect(version).to eq(3)
  end

  it "leaves a database alone that a newer release has migrated, in production" do
    allow(APP_CONFIG).to receive(:production?).and_return(true)
    described_class.run(db, directory)
    remove_migration(2)

    expect { described_class.run(db, directory) }
      .to output(/database is at version 2, but the newest migration file is 1/).to_stderr
    expect(db.tables).to include(:events, :tasks)
    expect(version).to eq(2)
  end

  it "still refuses to run when a migration in between is missing" do
    write_migration(3, :votes)
    remove_migration(2)

    expect { described_class.run(db, directory) }.to raise_error(Sequel::Migrator::Error, /Missing migration version: 2/)
  end
end
