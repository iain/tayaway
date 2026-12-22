# frozen_string_literal: true

require "sequel"

Sequel.extension :migration

# Brings a database up to date with the migration files in a directory.
#
# After a failed deploy, the previous release starts against a database that the
# newer one has already migrated. Sequel raises then, which would keep the
# previous release from starting. Migrations are additive, so it can run on the
# newer schema and there is nothing to do.
module Migrations
  class << self
    def run(db, directory)
      database_version, newest_file = versions(db, directory)

      if database_version <= newest_file
        Sequel::Migrator.run(db, directory)
      else
        warn "Skipping migrations: the database is at version #{database_version}, " \
             "but the newest migration file is #{newest_file}"
      end
    end

    private

    # Without allow_missing_migration_files, Sequel already raises here when the
    # database is ahead
    def versions(db, directory)
      migrator = Sequel::IntegerMigrator.new(db, directory, allow_missing_migration_files: true)
      [migrator.current, migrator.target]
    end
  end
end
