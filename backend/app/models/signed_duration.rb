# frozen_string_literal: true

# JSCalendar's SignedDuration (RFC 8984, section 1.4.7), such as "-PT15M" or
# "-P1DT15H". Weeks and days are nominal: a day is a calendar day, whatever
# its length. Hours, minutes and seconds are exact.
class SignedDuration < Data.define(:negative, :weeks, :days, :hours, :minutes, :seconds)
  FORMAT = /\A(-|\+)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?\z/

  class << self
    # nil when `value` isn't a SignedDuration
    def parse(value)
      match = FORMAT.match(value) if value.is_a?(String)
      if match.nil? || value.end_with?("P")
        nil
      else
        sign, weeks, days, hours, minutes, seconds = match.captures
        # The grammar runs hours, minutes, seconds without a gap: no "PT1H5S"
        if hours && seconds && minutes.nil?
          nil
        else
          new(
            negative: sign == "-",
            weeks: weeks.to_i, days: days.to_i,
            hours: hours.to_i, minutes: minutes.to_i, seconds: Rational(seconds || "0")
          )
        end
      end
    end
  end

  # Calendar days to move, with the sign
  def nominal_days
    signed((weeks * 7) + days)
  end

  # Seconds to move after the calendar days, with the sign
  def exact_seconds
    signed((hours * 3600) + (minutes * 60) + seconds)
  end

  # Roughly how far it reaches, for bounds
  def length_in_seconds
    (((weeks * 7) + days) * 86_400) + (hours * 3600) + (minutes * 60) + seconds
  end

  private

  def signed(amount)
    if negative
      -amount
    else
      amount
    end
  end
end
