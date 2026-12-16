# frozen_string_literal: true

require "spec_helper"

# The real server against the protocol version the real client sends: a
# client that doesn't know a merge rule a type uses is turned away by the
# gate, never left to guess (SYNC-G-510, SYNC-G-802)
RSpec.describe "[SYNC-G-510] merge rules and the client's protocol version" do
  let(:client_version) do
    source = File.read(File.expand_path("../../../frontend/src/api/protocolVersion.ts", __dir__))
    Integer(source[/export const PROTOCOL_VERSION = (\d+)/, 1])
  end

  let(:rules_in_use) do
    ObjectRegistry::TYPES.flat_map { |type| type.merge_rules.values_at(:fields, :deletion) }.uniq
  end

  it "lets the client through, and it knows every merge rule a type uses" do
    get "/api/auth/me", {}, { "HTTP_X_CLIENT_VERSION" => client_version.to_s }

    expect(last_response.status).not_to eq(426)
    expect(rules_in_use.reject { |name| MergeRules::SINCE_PROTOCOL.fetch(name) <= client_version }).to eq([])
  end

  it "turns away a client older than any merge rule a type uses" do
    rules_in_use.each do |name|
      older = MergeRules::SINCE_PROTOCOL.fetch(name) - 1

      get "/api/auth/me", {}, { "HTTP_X_CLIENT_VERSION" => older.to_s }

      expect(last_response.status).to eq(426), "a client at protocol #{older} wasn't turned away from #{name.inspect}"
    end
  end
end
