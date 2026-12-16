# frozen_string_literal: true

require "spec_helper"

# SYNC-G-601: a rejected change is reported with its reason, so a policy's
# refusal has to reach the user as a sentence, not as its code.
RSpec.describe "[SYNC-G-601] policy refusals" do
  def self.reasons
    Dir[File.expand_path("../../app/policies/*.rb", __dir__)].flat_map do |file|
      File.read(file).scan(/Failure\(:([a-z_]+)\)/).flatten
    end.uniq - ["reason"]
  end

  reasons.each do |reason|
    it "[SYNC-G-601 property] says in words why it refuses: #{reason}" do
      sentence = Policy.refusal(reason.to_sym)

      expect(sentence).to match(/\A[A-Z].*\.\z/)
      expect(sentence).not_to include("_")
    end
  end

  it "has a sentence for every reason a policy gives, and none for a reason no policy gives" do
    expect(Policy::REFUSALS.keys.map(&:to_s)).to match_array(self.class.reasons)
  end

  it "refuses with the sentence, and the reason beside it for clients that need the code" do
    workspace = TestFactories.workspace
    owner = TestFactories.user
    member = TestFactories.user
    TestFactories.workspace_membership(workspace: workspace, user: owner, role: "owner")
    membership = WorkspaceMembership.find(TestFactories.workspace_membership(workspace: workspace, user: member)[:id])
    event = Event.find(TestFactories.event(workspace: workspace, user: owner)[:id])

    error = EventPolicy.enforce(:delete, event, membership: membership).failure

    expect(error.to_api_hash).to eq(error: Policy.refusal(:not_owner), reason: "not_owner")
    expect(error.http_status).to eq(403)
  end
end
