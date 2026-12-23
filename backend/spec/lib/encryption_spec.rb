# frozen_string_literal: true

require "spec_helper"

RSpec.describe Encryption do
  let(:user_id) { SecureRandom.uuid }

  describe ".encrypt / .decrypt" do
    it "round-trips a plaintext value" do
      iban = "NL91ABNA0417164300"
      encrypted = described_class.encrypt(iban, user_id: user_id)
      expect(described_class.decrypt(encrypted, user_id: user_id)).to eq(iban)
    end

    it "returns text that can be sent as JSON" do
      encrypted = described_class.encrypt("José", user_id: user_id)
      expect(described_class.decrypt(encrypted, user_id: user_id).to_json).to eq('"José"')
    end

    it "refuses a value of an unknown version" do
      unknown = Base64.strict_encode64("\x09" + ("x" * 60))
      expect { described_class.decrypt(unknown, user_id: user_id) }
        .to raise_error(Encryption::Error, "Unknown encryption version 9")
    end

    it "produces different ciphertext on each call (random nonce)" do
      iban = "DE89370400440532013000"
      first = described_class.encrypt(iban, user_id: user_id)
      second = described_class.encrypt(iban, user_id: user_id)
      expect(first).not_to eq(second)
    end

    it "fails to decrypt when user_id does not match (AAD mismatch)" do
      encrypted = described_class.encrypt("NL91ABNA0417164300", user_id: user_id)
      expect {
        described_class.decrypt(encrypted, user_id: SecureRandom.uuid)
      }.to raise_error(RbNaCl::CryptoError)
    end
  end

  context "with a separate user data key" do
    let(:user_data_key) { SecureRandom.bytes(32) }

    def encrypt_with_app_secret(plaintext)
      APP_CONFIG.with(user_data_key: nil) { described_class.encrypt(plaintext, user_id: user_id) }
    end

    it "still decrypts after the app secret is replaced" do
      APP_CONFIG.with(user_data_key: user_data_key) do
        encrypted = described_class.encrypt("NL91ABNA0417164300", user_id: user_id)

        APP_CONFIG.with(app_secret: SecureRandom.bytes(32)) do
          expect(described_class.decrypt(encrypted, user_id: user_id)).to eq("NL91ABNA0417164300")
        end
      end
    end

    it "still decrypts values encrypted before the key was set" do
      encrypted = encrypt_with_app_secret("NL91ABNA0417164300")

      APP_CONFIG.with(user_data_key: user_data_key) do
        expect(described_class.decrypt(encrypted, user_id: user_id)).to eq("NL91ABNA0417164300")
      end
    end
  end

  it "names the missing variable when a value needs a user data key that isn't set" do
    encrypted = APP_CONFIG.with(user_data_key: SecureRandom.bytes(32)) do
      described_class.encrypt("NL91ABNA0417164300", user_id: user_id)
    end

    APP_CONFIG.with(user_data_key: nil) do
      expect { described_class.decrypt(encrypted, user_id: user_id) }
        .to raise_error(Encryption::Error, /USER_DATA_KEY is not set/)
    end
  end

  describe ".version" do
    it "tells that a value needs the app secret" do
      APP_CONFIG.with(user_data_key: nil) do
        encrypted = described_class.encrypt("NL91ABNA0417164300", user_id: user_id)
        expect(described_class.version(encrypted)).to eq(described_class::APP_SECRET_VERSION)
      end
    end

    it "tells that a value needs the user data key" do
      APP_CONFIG.with(user_data_key: SecureRandom.bytes(32)) do
        encrypted = described_class.encrypt("NL91ABNA0417164300", user_id: user_id)
        expect(described_class.version(encrypted)).to eq(described_class::USER_DATA_KEY_VERSION)
      end
    end

    it "returns nil for a plaintext IBAN" do
      expect(described_class.version("NL91ABNA0417164300")).to be_nil
    end

    it "returns nil for a short Base64 string (not enough bytes)" do
      expect(described_class.version(Base64.strict_encode64("\x02short"))).to be_nil
    end

    it "returns nil for a non-Base64 string" do
      expect(described_class.version("not base64!!!")).to be_nil
    end
  end
end
