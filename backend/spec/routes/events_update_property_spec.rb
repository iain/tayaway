# frozen_string_literal: true

require "spec_helper"

# Two members edit the same event from their own devices, each sending only
# the fields it changed, in whatever order the requests arrive. Every field
# ends with the value last sent for it, so edits to different fields all
# survive (SYNC-G-502).
RSpec.describe "Event edits over generated histories" do
  def app = Rack::Lint.new(super)

  def fields
    {
      "name" => Pbt.nat(max: 3).map { |n| "Name #{n}" },
      "description" => Pbt.constant_from("", "First words", "Other words"),
      "location_name" => Pbt.constant_from("", "Hall", "Park"),
      "timezone" => Pbt.constant_from("Europe/Amsterdam", "America/New_York")
    }
  end

  # One device's edit: a value for each of some of the fields
  def edit
    Pbt.tuple(Pbt.nat(max: 1), *fields.values.map { |value| Pbt.one_of(Pbt.constant(nil), value) })
  end

  def changes_of(edit)
    fields.keys.zip(edit.drop(1)).reject { |_field, value| value.nil? }.to_h
  end

  def stored(event, field)
    DB[:events].where(id: event[:id]).get(field.to_sym).to_s
  end

  it "[SYNC-G-502 property] keeps the last value sent for each field, so edits to different fields all survive" do
    SyncProperty.assert(Pbt.array(edit, max: 8)) do |edits|
      workspace = TestFactories.workspace
      sessions = Array.new(2) do
        user = TestFactories.user
        TestFactories.workspace_membership(workspace: workspace, user: user, role: "admin")
        TestFactories.session(user: user)
      end
      event = TestFactories.event(workspace: workspace, user: TestFactories.user)
      expected = fields.keys.to_h { |field| [field, stored(event, field)] }

      edits.each do |edit|
        changes = changes_of(edit)
        put "/api/events/#{event[:id]}", changes.to_json,
            { "HTTP_COOKIE" => "session_token=#{sessions[edit[0]][:token]}", "HTTP_X_CSRF_PROTECTION" => "1",
              "CONTENT_TYPE" => "application/json", "HTTP_X_CLIENT_VERSION" => "3" }
        expect(last_response.status).to eq(200)
        expected.merge!(changes)
      end

      expect(fields.keys.to_h { |field| [field, stored(event, field)] }).to eq(expected)
    end
  end
end
