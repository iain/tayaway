# frozen_string_literal: true

require "sequel"

Sequel.extension :migration

# Brings a database up to date with the migration files in a directory.
#
# After a failed deploy, the previous release starts against a database that the
# newer one has already migrated. Sequel raises then, which would keep the
# previous release from starting. Migrations are additive, so it can run on the
# newer schema and there is nothing to do.
#
# Outside production, a database that is ahead was migrated on another branch,
# and may lack this branch's own migrations. There the error is right.
module Migrations
  class << self
    def run(db, directory)
      database_version, newest_file = versions(db, directory)

      if APP_CONFIG.production? && database_version > newest_file
        warn "Skipping migrations: the database is at version #{database_version}, " \
             "but the newest migration file is #{newest_file}"
      else
        Sequel::Migrator.run(db, directory)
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
