# frozen_string_literal: true

require "spec_helper"
require "rake"

RSpec.describe "rake db:encryption_report" do
  # Loaded before each example, since the Rakefile reloads APP_CONFIG, which
  # would undo an APP_CONFIG.with around it.
  let!(:rake) do
    app = Rake::Application.new
    Rake.application = app
    load File.expand_path("../../Rakefile", __dir__)
    app
  end

  after do
    Rake.application = Rake::Application.new
  end

  def store_encrypted(user_id, column)
    DB[:users].where(id: user_id).update(column => Encryption.encrypt("value", user_id: user_id))
  end

  it "counts the values of every encrypted field by the key they need" do
    first_id = TestFactories.user[:id]
    second_id = TestFactories.user[:id]
    APP_CONFIG.with(user_data_key: nil) do
      store_encrypted(first_id, :iban)
      store_encrypted(first_id, :iban_holder_name)
    end

    APP_CONFIG.with(user_data_key: SecureRandom.bytes(32)) do
      store_encrypted(second_id, :iban)
      DB[:users].where(id: second_id).update(birthday: "1990-06-15")

      expect { rake["db:encryption_report"].invoke }.to output(<<~REPORT).to_stdout
        iban: 1 USER_DATA_KEY, 1 APP_SECRET, 0 not encrypted
        iban_holder_name: 0 USER_DATA_KEY, 1 APP_SECRET, 0 not encrypted
        phone_number: 0 USER_DATA_KEY, 0 APP_SECRET, 0 not encrypted
        birthday: 0 USER_DATA_KEY, 0 APP_SECRET, 1 not encrypted
        Values that still need APP_SECRET: 2
      REPORT
    end
  end
end
