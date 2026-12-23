# frozen_string_literal: true

# Moves the encrypted columns of the users table to the key that new values are
# encrypted with. doc/user-data-encryption.md has the steps around it.
module UserDataEncryption
  COLUMNS = %i[iban iban_holder_name phone_number birthday].freeze

  class << self
    def reencrypt
      DB[:users].select_order_map(:id).each { |user_id| reencrypt_user(user_id) }
    end

    def report
      versions = COLUMNS.to_h { |column| [column, versions_in(column)] }

      lines = versions.map do |column, found|
        "#{column}: #{found.count(Encryption::USER_DATA_KEY_VERSION)} USER_DATA_KEY, " \
          "#{found.count(Encryption::APP_SECRET_VERSION)} APP_SECRET, #{found.count(nil)} not encrypted"
      end
      remaining = versions.values.flatten.count(Encryption::APP_SECRET_VERSION)
      [*lines, "Values that still need APP_SECRET: #{remaining}"].join("\n")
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
        values = user.for_update.select(*COLUMNS).first.to_h.compact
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
