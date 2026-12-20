# frozen_string_literal: true

# Ids clients create for their objects (SYNC-G-203). A resend gets its
# stored outcome before it reaches a service (SyncMutation), so a create
# whose id is taken is never a replay: it is refused, and nothing of the
# row holding the id is shown, whoever it belongs to.
module ClientId
  class << self
    # Without an id the server picks one
    def unused(model, id, field: "Id")
      if id && !UUID::REGEX.match?(id.to_s)
        Failure(ServiceError.validation("#{field} must be a UUID"))
      elsif id.nil? || model.find(id).nil?
        Success()
      else
        Failure(ServiceError.conflict("Something with this id already exists"))
      end
    end
  end
end
