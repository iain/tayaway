# frozen_string_literal: true

require "spec_helper"

RSpec.describe ObjectRegistry do
  describe "every registered entry" do
    ObjectRegistry::TYPES.each do |entry|
      context "when the entry is #{entry.key}" do
        if entry.policy
          it "has a policy class that resolves and exposes ACTIONS" do
            policy_class = Object.const_get(entry.policy)
            expect(policy_class).to respond_to(:new)
            expect(policy_class.const_get(:ACTIONS)).to be_an(Array)
          end
        else
          # Policyless entries skip the per-viewer permission attacher and
          # must therefore deliver only via the user-audience path, where
          # the recipient itself is the authorisation gate.
          it "is a user-audience entry (no policy → recipient is the audience)" do
            expect(entry.user_audience?).to be(true)
          end
        end

        it "has a serializer_class satisfying the pool-serializer contract" do
          expect(entry.serializer_class).to respond_to(:serialize_batch)
        end

        it "has a model name that resolves to a class" do
          expect { Object.const_get(entry.model) }.not_to raise_error
          expect(Object.const_get(entry.model)).to respond_to(:new)
        end

        it "is discoverable via BY_CLIENT_TYPE by its client_type" do
          expect(ObjectRegistry::BY_CLIENT_TYPE[entry.client_type]).to eq(entry)
        end

        it "declares an audience the rest of the system understands" do
          expect(entry.audience).to(eq(:workspace).or(eq(:user)))
        end
      end
    end
  end

  describe "::Entry" do
    it "requires serializer_class and policy when constructing a new entry" do
      expect do
        ObjectRegistry::Entry.new(
          key: "x", model: "X", client_type: "x", tracks_user: false
        )
      end.to raise_error(ArgumentError, /missing keyword/)
    end

    it "defaults audience to :workspace so existing entries keep their semantics" do
      entry = ObjectRegistry::Entry.new(
        key: "x", model: "Workspace", client_type: "x", tracks_user: false,
        policy: "WorkspacePolicy", serializer_class: WorkspaceSerializer
      )
      expect(entry.audience).to eq(:workspace)
      expect(entry.workspace_audience?).to be(true)
      expect(entry.user_audience?).to be(false)
    end
  end

  # Locks in which entries opt into the optional policy_context_batch
  # prefetch. If a new serializer needs prefetched policy kwargs, add it
  # here as a load-bearing acknowledgement; if a serializer loses its
  # prefetch (or grows one accidentally), this spec catches the drift.
  describe "policy_context_batch opt-in" do
    opt_ins = %w[event date_poll date_range expense settlement settlement_transfer chore_roster attendance guest].freeze

    ObjectRegistry::TYPES.each do |entry|
      context "when the entry is #{entry.key}" do
        if opt_ins.include?(entry.key)
          it "defines policy_context_batch (PoolSerializer feeds it prefetched kwargs)" do
            expect(entry.serializer_class).to respond_to(:policy_context_batch)
          end
        else
          it "does not define policy_context_batch (PoolSerializer falls back to {})" do
            expect(entry.serializer_class).not_to respond_to(:policy_context_batch)
          end
        end
      end
    end
  end

  describe "core types" do
    it "lists the types a first load sends first, as clients name them" do
      expect(ObjectRegistry::CORE_CLIENT_TYPES).to contain_exactly("workspace", "member", "event", "notification")
      expect(ObjectRegistry::CORE_CLIENT_TYPES).to be_frozen
    end
  end
end
