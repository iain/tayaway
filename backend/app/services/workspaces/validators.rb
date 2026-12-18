# frozen_string_literal: true

module Workspaces
  # Shared validators for Workspaces services.
  module Validators
    include LengthValidation

    def validate_name(name, required: true)
      validate_length(name, max: ValidationLimits::SHORT_STRING, field: "Name", required: required)
    end

    # Blank means "use the default" (create) or "no change" (update); anything
    # else must be a known IANA identifier (see Timezones.blank_or_valid?).
    def validate_timezone(timezone)
      if Timezones.blank_or_valid?(timezone)
        Success(true)
      else
        Failure(ServiceError.validation("Unknown timezone"))
      end
    end

    # nil means "no change". Returns the areas in their canonical order.
    def validate_features(features)
      unknown = Array(features) - Workspace::FEATURES
      if features.nil?
        Success(nil)
      elsif !features.is_a?(Array)
        Failure(ServiceError.validation("Areas must be a list"))
      elsif unknown.any?
        Failure(ServiceError.validation("Unknown area: #{unknown.join(", ")}"))
      elsif features.empty?
        Failure(ServiceError.validation("Keep at least one area on"))
      else
        Success(Workspace::FEATURES & features)
      end
    end
  end
end
