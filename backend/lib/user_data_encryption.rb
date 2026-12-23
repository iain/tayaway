# frozen_string_literal: true

# Moves the encrypted columns of the users table to the key that new values are
# encrypted with. doc/user-data-encryption.md has the steps around it.
module UserDataEncryption
  class << self
    def reencrypt
      DB[:users].select_order_map(:id).each { |user_id| reencrypt_user(user_id) }
    end

    def report
      lines = []
      remaining = 0

      User::ENCRYPTED_COLUMNS.each do |column|
        versions = versions_in(column)
        with_user_data_key = versions.count(Encryption::USER_DATA_KEY_VERSION)
        with_app_secret = versions.count(Encryption::APP_SECRET_VERSION)
        not_encrypted = versions.count(nil)

        lines << "#{column}: #{with_user_data_key} USER_DATA_KEY, #{with_app_secret} APP_SECRET, #{not_encrypted} not encrypted"
        remaining += with_app_secret
      end

      lines << "Values that still need APP_SECRET: #{remaining}"
    end

    private

    def versions_in(column)
      DB[:users].exclude(column => nil).select_map(column).map { |value| Encryption.version(value) }
    end

    # Locks the row, so a profile saved at the same moment isn't overwritten
    # with the value from before it.
    def reencrypt_user(user_id)
      DB.transaction do
        user = DB[:users].where(id: user_id)
        values = user.for_update.select(*User::ENCRYPTED_COLUMNS).first.to_h.compact
        outdated = values.select { |_column, value| Encryption.version(value) == Encryption::APP_SECRET_VERSION }

        if outdated.any?
          user.update(outdated.transform_values { |value| reencrypt_value(value, user_id) })
        end
      end
    end

    def reencrypt_value(value, user_id)
      plaintext = Encryption.decrypt(value, user_id: user_id)
      Encryption.encrypt(plaintext, user_id: user_id)
    end
  end
end
