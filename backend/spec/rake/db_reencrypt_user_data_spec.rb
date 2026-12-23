# frozen_string_literal: true

require "spec_helper"
require "rake"

RSpec.describe "rake db:reencrypt_user_data", :silence_stdout do
  # Loaded before each example, since the Rakefile reloads APP_CONFIG, which
  # would undo an APP_CONFIG.with around it.
  let!(:rake) do
    app = Rake::Application.new
    Rake.application = app
    load File.expand_path("../../Rakefile", __dir__)
    app
  end

  let(:user_data_key) { SecureRandom.bytes(32) }
  let(:user_id) { TestFactories.user[:id] }

  after do
    Rake.application = Rake::Application.new
  end

  def store_encrypted(values)
    encrypted = values.transform_values { |value| Encryption.encrypt(value, user_id: user_id) }
    DB[:users].where(id: user_id).update(encrypted)
  end

  def store_encrypted_with_app_secret(values)
    APP_CONFIG.with(user_data_key: nil) { store_encrypted(values) }
  end

  it "keeps every encrypted field readable once the app secret is replaced" do
    store_encrypted_with_app_secret(
      iban: "NL91ABNA0417164300",
      iban_holder_name: "A. Example",
      phone_number: "+31612345678",
      birthday: "1990-06-15"
    )

    APP_CONFIG.with(user_data_key: user_data_key) do
      rake["db:reencrypt_user_data"].invoke

      APP_CONFIG.with(app_secret: SecureRandom.bytes(32)) do
        expect(User.find(user_id)).to have_attributes(
          iban: "NL91ABNA0417164300",
          iban_holder_name: "A. Example",
          phone_number: "+31612345678",
          birthday: Date.new(1990, 6, 15)
        )
      end
    end
  end

  it "leaves users alone whose data already uses the key" do
    APP_CONFIG.with(user_data_key: user_data_key) do
      store_encrypted(iban: "NL91ABNA0417164300")

      expect { rake["db:reencrypt_user_data"].invoke }.not_to(change { DB[:users].first(id: user_id) })
    end
  end

  it "reports what still needs the app secret" do
    store_encrypted_with_app_secret(iban: "NL91ABNA0417164300")

    APP_CONFIG.with(user_data_key: user_data_key) do
      expect { rake["db:reencrypt_user_data"].invoke }.to output(/^Values that still need APP_SECRET: 0$/).to_stdout
    end
  end

  it "refuses to run without a user data key" do
    APP_CONFIG.with(user_data_key: nil) do
      expect { rake["db:reencrypt_user_data"].invoke }
        .to raise_error(SystemExit).and output(/USER_DATA_KEY is not set/).to_stderr
    end
  end
end
