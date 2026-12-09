# frozen_string_literal: true

require "spec_helper"

RSpec.describe Sync::Prioritize do
  before { DB.run("SET CONSTRAINTS ALL IMMEDIATE") }

  def keyed(objects)
    objects.to_h { |object| [[object[:objectType], object[:id]], object] }
  end

  # The ids an object refers to through its *Id fields, among those sent
  def references(object, ids)
    object.select { |key, value| key.to_s.end_with?("Id") && ids.include?(value) }.values
  end

  # Whether an object leads to the event through its references, however
  # many steps up
  def leads_to?(object, event_id, by_id, seen = Set.new)
    if object[:id] == event_id
      true
    elsif seen.include?(object[:id])
      false
    else
      seen << object[:id]
      references(object, by_id.keys).any? { |id| leads_to?(by_id.fetch(id), event_id, by_id, seen) }
    end
  end

  it "[SYNC-G-204 property] a first load in parts holds what one reset holds, with the core, everything under a deep-linked event and the confirmations first" do
    SyncProperty.assert(Pbt.tuple(SyncHistory.steps, Pbt.nat(max: 5))) do |steps, focus_index|
      workspace = TestFactories.workspace
      viewer = TestFactories.user
      TestFactories.workspace_membership(workspace: workspace, user: viewer, role: "member")
      history = SyncHistory.new(workspace: workspace, viewer: viewer)
      history.seed
      steps.each { |step| history.run(step) }
      reset = Sync::Pull.call(scope: "workspace:#{workspace[:id]}", cursor: nil, user_id: viewer[:id],
                              client_id: nil, verify: false, now: Time.now
      ).value!
      events = reset[:objects].select { |object| object[:objectType] == "event" }
      focus = events[focus_index]&.fetch(:id)

      first, second = described_class.split(reset, focus_event_id: focus)

      sent = first[:objects] + second[:objects]
      expect(sent.size).to eq(reset[:objects].size)
      expect(keyed(sent)).to eq(keyed(reset[:objects]))
      by_id = reset[:objects].to_h { |object| [object[:id], object] }
      expected_first = reset[:objects].select do |object|
        described_class::CORE_TYPES.include?(object[:objectType]) || (focus && leads_to?(object, focus, by_id))
      end
      expect(keyed(first[:objects])).to eq(keyed(expected_first))
      expect(first.slice(:deleted, :confirmedUpTo, :confirmedMutations))
        .to eq(reset.slice(:deleted, :confirmedUpTo, :confirmedMutations))
      expect(second[:to]).to eq(reset[:to])
    end
  end
end
