# frozen_string_literal: true

require "digest"
require "json"

module Sync
  # A fingerprint of a scope's state, for divergence detection (SYNC-G-313).
  # The client computes the same over its own server state for the scope
  # (frontend/src/api/checksum.ts), so both encode each object alike: as the
  # JSON the client received, keys sorted, strings escaping only quotes and
  # backslashes, numbers as JavaScript writes them. Each object's line starts
  # with its type and id, which decide the lines' order on both sides.
  # spec/fixtures/sync_checksum.json holds the cases both sides check.
  module Checksum
    class << self
      def of(objects)
        lines = objects.map { |object| line(JSON.parse(JSON.generate(object))) }
        Digest::SHA256.hexdigest(lines.sort.join("\n"))
      end

      private

      def line(object)
        "#{object['objectType']}:#{object['id']}\t#{canonical(object)}"
      end

      def canonical(value)
        case value
        when Hash
          pairs = value.keys.sort.map { |key| "#{string(key)}:#{canonical(value[key])}" }
          "{#{pairs.join(',')}}"
        when Array
          "[#{value.map { |item| canonical(item) }.join(',')}]"
        when String
          string(value)
        when Numeric
          JavaScriptNumber.format(value)
        when nil
          "null"
        else
          value.to_s
        end
      end

      def string(value)
        escaped = value.gsub("\\") { "\\\\" }.gsub('"') { '\\"' }
        "\"#{escaped}\""
      end
    end

    # A number as JavaScript's String(number) writes it (ECMA-262,
    # Number::toString). Ruby and JavaScript both print a float's shortest
    # round-trip digits; only where the point goes and when to use an
    # exponent differ.
    module JavaScriptNumber
      class << self
        def format(number)
          if number.is_a?(Integer)
            number.to_s
          elsif number.zero?
            "0"
          else
            float(number.to_f)
          end
        end

        private

        def float(number)
          digits, point = digits_and_point(number.abs)
          sign = ""
          if number.negative?
            sign = "-"
          end
          "#{sign}#{place(digits, point)}"
        end

        # The shortest digits, and where the point goes: the number is
        # 0.digits times ten to the point
        def digits_and_point(number)
          mantissa, exponent = number.to_s.split("e")
          whole, fraction = mantissa.split(".")
          digits = "#{whole}#{fraction}"
          point = whole.length + exponent.to_i
          leading = digits.length - digits.sub(/\A0+/, "").length
          [digits.sub(/\A0+/, "").sub(/0+\z/, ""), point - leading]
        end

        def place(digits, point)
          count = digits.length
          if count <= point && point <= 21
            digits + ("0" * (point - count))
          elsif point.positive? && point <= 21
            "#{digits[0, point]}.#{digits[point..]}"
          elsif point > -6 && point <= 0
            "0.#{'0' * -point}#{digits}"
          else
            exponential(digits, point - 1)
          end
        end

        def exponential(digits, exponent)
          sign = "+"
          if exponent.negative?
            sign = "-"
          end
          mantissa = digits
          if digits.length > 1
            mantissa = "#{digits[0]}.#{digits[1..]}"
          end
          "#{mantissa}e#{sign}#{exponent.abs}"
        end
      end
    end
  end
end
