# frozen_string_literal: true

require "rbnacl"
require "openssl"
require "base64"

# libsodium encryption helper for sensitive fields stored on the users table.
#
# Stored format: Base64(version ‖ nonce ‖ ct+tag)
# Cipher: XChaCha20-Poly1305 AEAD with "user:<uuid>" as associated data,
# binding each ciphertext to its owning row.
#
# The version says which secret the key is derived from: 2 is APP_SECRET, 3 is
# USER_DATA_KEY. New values use USER_DATA_KEY once it is set, and version 2
# stays readable. doc/user-data-encryption.md explains how to move between them.
module Encryption
  Error = Class.new(StandardError)

  APP_SECRET_VERSION = 2
  USER_DATA_KEY_VERSION = 3

  NONCE_BYTES = 24
  TAG_BYTES   = 16

  class << self
    def encrypt(plaintext, user_id:)
      version = current_version
      nonce = RbNaCl::Random.random_bytes(NONCE_BYTES)
      ct = aead(version).encrypt(nonce, plaintext, aad_for(user_id))
      Base64.strict_encode64([version].pack("C") + nonce + ct)
    end

    def decrypt(encoded, user_id:)
      raw = Base64.strict_decode64(encoded)
      nonce = raw.byteslice(1, NONCE_BYTES)
      ct    = raw.byteslice((1 + NONCE_BYTES)..)
      plaintext = aead(raw.getbyte(0)).decrypt(nonce, ct, aad_for(user_id))
      # RbNaCl returns binary strings, which JSON refuses beyond ASCII
      plaintext.force_encoding(Encoding::UTF_8)
    end

    # The version of an encrypted value, or nil for anything else.
    def version(value)
      raw = Base64.strict_decode64(value)
      first_byte = raw.getbyte(0)
      known_version = [APP_SECRET_VERSION, USER_DATA_KEY_VERSION].include?(first_byte)
      long_enough = raw.bytesize >= 1 + NONCE_BYTES + TAG_BYTES

      if known_version && long_enough
        first_byte
      else
        nil
      end
    rescue ArgumentError
      nil
    end

    private

    def current_version
      if APP_CONFIG.user_data_key
        USER_DATA_KEY_VERSION
      else
        APP_SECRET_VERSION
      end
    end

    def aad_for(user_id)
      "user:#{user_id}"
    end

    def aead(version)
      RbNaCl::AEAD::XChaCha20Poly1305IETF.new(encryption_key(version))
    end

    def encryption_key(version)
      if version == USER_DATA_KEY_VERSION
        derive_key(user_data_key, salt: "tayaway-user-data", info: "xchacha20-poly1305")
      elsif version == APP_SECRET_VERSION
        derive_key(APP_CONFIG.app_secret, salt: "tayaway-iban-encryption", info: "iban-nacl-secretbox")
      else
        raise Error, "Unknown encryption version #{version.inspect}"
      end
    end

    def user_data_key
      APP_CONFIG.user_data_key || raise(Error, "USER_DATA_KEY is not set, but this value was encrypted with it")
    end

    def derive_key(secret, salt:, info:)
      OpenSSL::KDF.hkdf(secret, salt: salt, info: info, length: 32, hash: "SHA256")
    end
  end
end
