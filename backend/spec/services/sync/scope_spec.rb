# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Scope do
  let(:uuid) { "0f8fad5b-d9cb-469f-a165-70867728950e" }

  it "names a workspace's scope the way the change log does" do
    expect(described_class.workspace(uuid)).to eq("workspace:#{uuid}")
  end

  it "names a user's own scope" do
    expect(described_class.user("42")).to eq("user:42")
  end

  describe ".workspace_id" do
    it "reads the id from a workspace scope" do
      expect(described_class.workspace_id("workspace:#{uuid}")).to eq(uuid)
    end

    it "refuses an id not written as the log names it" do
      expect(described_class.workspace_id("workspace:#{uuid.upcase}")).to be_nil
    end

    it "refuses a user scope" do
      expect(described_class.workspace_id("user:42")).to be_nil
    end

    it "refuses anything around the scope" do
      expect(described_class.workspace_id("x workspace:#{uuid}\n")).to be_nil
    end
  end

  describe ".user_id" do
    it "reads the id from a user scope" do
      expect(described_class.user_id("user:42")).to eq("42")
    end
  end

  it "says which kind a scope is" do
    expect(described_class.kind("workspace:#{uuid}")).to eq("workspace")
    expect(described_class.kind("user:42")).to eq("user")
  end
end
