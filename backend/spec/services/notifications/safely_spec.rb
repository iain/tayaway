# frozen_string_literal: true

require "spec_helper"

RSpec.describe Notifications::Safely do
  describe ".deliver" do
    it "returns whatever the block returns when nothing raises" do
      result = described_class.deliver(context: "Spec") { 42 }

      expect(result).to eq(42)
    end

    context "when the block raises in production" do
      around { |example| APP_CONFIG.with(app_env: "production") { example.run } }

      it "logs with the context and swallows the error" do
        allow(APP_LOGGER).to receive(:error)

        expect do
          described_class.deliver(context: "Some::Service") { raise "boom" }
        end.not_to raise_error

        expect(APP_LOGGER).to have_received(:error) do |&block|
          expect(block.call).to include("[Some::Service]", "boom")
        end
      end

      it "keeps what the surrounding transaction did when a query fails" do
        user = TestFactories.user

        described_class.deliver(context: "Some::Service") { DB[:events].insert(workspace_id: SecureRandom.uuid, name: "Party") }

        expect(DB[:users].where(id: user[:id]).count).to eq(1)
      end

      it "keeps nothing of a delivery that fails half way in a transaction" do
        user = TestFactories.user

        rename_and_fail(user)

        expect(DB[:users].where(id: user[:id]).get(:name)).to eq(user[:name])
      end

      it "keeps what was already delivered outside a transaction, such as a security email", :committed do
        user = TestFactories.user

        rename_and_fail(user)

        expect(DB[:users].where(id: user[:id]).get(:name)).to eq("Changed")
      end

      def rename_and_fail(user)
        described_class.deliver(context: "Some::Service") do
          DB[:users].where(id: user[:id]).update(name: "Changed")
          raise "boom"
        end
      end
    end

    context "when the block raises in test" do
      it "re-raises so spec failures aren't masked" do
        expect do
          described_class.deliver(context: "Spec") { raise "boom" }
        end.to raise_error("boom")
      end
    end
  end
end
