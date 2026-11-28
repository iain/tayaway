# frozen_string_literal: true

require "spec_helper"

# A synced table without the change-log trigger silently stops syncing
# (doc/sync/protocol-redesign.md, Risks), so every registry entry is checked.
RSpec.describe "change log coverage" do
  def triggers_on(table)
    DB[:pg_trigger]
      .join(:pg_class, oid: :tgrelid)
      .where(relname: table.to_s, tgisinternal: false)
      .select_map(:tgname)
  end

  ObjectRegistry::TYPES.each do |entry|
    describe entry.key do
      let(:table) { Object.const_get(entry.model).table_name }

      it "names its scope from the row itself" do
        columns = DB.schema(table).map(&:first)

        if entry.user_audience?
          expect(columns).to include(:user_id)
        elsif entry.key == "workspace"
          expect(columns).to include(:id)
        else
          expect(columns).to include(:workspace_id)
        end
      end

      it "writes every change to the change log" do
        expect(triggers_on(table)).to include("#{table}_sync_change")
      end
    end
  end
end
