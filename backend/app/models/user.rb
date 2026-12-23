# frozen_string_literal: true

# Read-only user model.
class User < Data.define(:id, :email, :name, :phone_number, :birthday, :location_name, :location_coordinates, :iban, :iban_holder_name, :timezone, :created_at, :updated_at)
  # Decrypted by from_row and moved to a new key by UserDataEncryption, so a
  # column that is encrypted on write has to be listed here.
  ENCRYPTED_COLUMNS = %i[iban iban_holder_name phone_number birthday].freeze

  # Serializes the user for API responses. IBAN is deliberately excluded —
  # it must only appear (masked) in the authenticated /api/auth/me response.
  # The sender of an unpaid transfer can fetch the recipient's full IBAN via
  # the per-transfer payment-details endpoint; no other surface exposes it.
  def to_api_hash
    {
      id: id.to_s,
      objectType: "user",
      email: email.to_s,
      name: name,
      phoneNumber: phone_number,
      birthday: birthday&.iso8601,
      locationName: location_name,
      latitude: location_coordinates&.[](1),
      longitude: location_coordinates&.[](0),
      createdAt: created_at.iso8601(3),
      updatedAt: updated_at.iso8601(6)
    }
  end

  class << self
    def find(id)
      dataset.where(id: id).first
    end

    def find_by_email(email)
      dataset.where(Sequel.lit("LOWER(email) = ?", email.to_s.downcase)).first
    end

    def for_ids(ids)
      return [] if ids.empty?

      dataset.where(id: ids).all
    end

    private

    def decrypt_field(value, user_id:)
      return nil if value.nil?

      Encryption.decrypt(value, user_id: user_id)
    end

    def dataset
      DB[:users].with_row_proc(method(:from_row))
    end

    def from_row(row)
      user_id = row[:id]

      decrypted = ENCRYPTED_COLUMNS.to_h { |column| [column, decrypt_field(row[column], user_id: user_id)] }
      birthday = decrypted[:birthday] ? Date.parse(decrypted[:birthday]) : nil

      new(
        id: UUID.new(user_id),
        email: EmailAddress.new(row[:email]),
        name: row[:name],
        phone_number: decrypted[:phone_number],
        birthday: birthday,
        location_name: row[:location_name],
        location_coordinates: PointParser.parse(row[:location_coordinates]),
        iban: decrypted[:iban],
        iban_holder_name: decrypted[:iban_holder_name],
        timezone: row[:timezone],
        created_at: row[:created_at],
        updated_at: row[:updated_at]
      )
    end
  end
end
