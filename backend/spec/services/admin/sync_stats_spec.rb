# frozen_string_literal: true

require "spec_helper"

RSpec.describe Admin::SyncStats do
  let(:now) { Time.now.round }
  let(:user) { TestFactories.user }

  before { allow(Time).to receive(:now).and_return(now) }

  def report(kind: "stuck", client_id: nil, age: 60)
    DB[:sync_client_reports].insert(user_id: user[:id], client_id: client_id, kind: kind,
                                    details: Sequel.pg_jsonb({}), created_at: now - age
    )
  end

  it "[SYNC-G-1103] shows sync clients and what they reported lately, worst first" do
    stuck = SecureRandom.uuid
    diverged = SecureRandom.uuid
    DB[:sync_clients].insert(client_id: stuck, user_id: user[:id], last_mutation_id: 9)
    3.times { report(client_id: stuck) }
    report(kind: "divergence", client_id: diverged)
    report(kind: "divergence")

    stats = described_class.call

    expect(stats[:clients]).to eq(1)
    expect(stats[:reports_24h]).to eq("stuck" => 3, "divergence" => 2)
    worst_first = [
      { client_id: stuck, user_id: user[:id], reports: 3 },
      { client_id: diverged, user_id: user[:id], reports: 1 }
    ]
    expect(stats[:troubled]).to eq(worst_first)
  end

  it "[SYNC-G-1103] counts reports from the last 24 hours only" do
    report(age: 86_399)
    report(kind: "divergence", age: 86_400)

    expect(described_class.call[:reports_24h]).to eq("stuck" => 1)
  end

  it "[SYNC-G-1103] lists the 20 clients reporting most" do
    clients = Array.new(21) { SecureRandom.uuid }
    clients.each_with_index { |client_id, index| (index + 1).times { report(client_id: client_id) } }

    troubled = described_class.call[:troubled]

    expect(troubled.map { |row| row[:client_id] }).to eq(clients.drop(1).reverse)
  end
end
