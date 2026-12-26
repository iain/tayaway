# frozen_string_literal: true

require "spec_helper"

RSpec.describe Notifications::Kinds::ChangeOverwritten do
  def payload(your_value)
    described_class.in_app_payload(
      object_label: "Dishes", field_label: "note", your_value: your_value, by_name: "Sam", href: "/"
    )
  end

  it "says what the replaced value was" do
    expect(payload("Bring gloves")).to include(title: "Sam changed Dishes after you", body: "Your note was “Bring gloves”.")
  end

  it "says so when they had cleared it" do
    expect(payload("")).to include(body: "You had cleared the note.")
  end
end
