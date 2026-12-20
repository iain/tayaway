# frozen_string_literal: true

require "spec_helper"

RSpec.describe SignedDuration do
  it "reads the signed durations RFC 8984's grammar allows" do
    {
      "PT0S" => [0, 0],
      "-PT15M" => [0, -900],
      "+PT1H30M" => [0, 5400],
      "-P1D" => [-1, 0],
      "-P1W2D" => [-9, 0],
      "P1DT1H1M1S" => [1, 3661],
      "PT1M30S" => [0, 90],
      "PT1.5S" => [0, 1.5]
    }.each do |value, (days, seconds)|
      duration = described_class.parse(value)
      expect([duration&.nominal_days, duration&.exact_seconds]).to eq([days, seconds]), value
    end
  end

  it "refuses what the grammar doesn't allow" do
    ["", "P", "-P", "PT", "P1Y", "P1M", "PT1H5S", "P1D1W", "PT1.S", "PT1.5M", "1D", "-PT-1M", nil, 15].each do |value|
      expect(described_class.parse(value)).to be_nil, value.inspect
    end
  end
end
