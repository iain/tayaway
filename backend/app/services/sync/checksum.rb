# frozen_string_literal: true

require "bigdecimal"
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
        # evilution:equivalent: each line is a fresh string, so flat_map is map (map! is caught: it changes the caller's array)
        lines = objects.map { |object| line(object) }
        # evilution:equivalent: lines is a fresh array, so sort! is sort
        sorted = lines.sort
        Digest::SHA256.hexdigest(sorted.join("\n"))
      end

      private

      def line(object)
        received = JSON.parse(JSON.generate(object))
        "#{received.fetch('objectType')}:#{received.fetch('id')}\t#{canonical(received)}"
      end

      def canonical(value)
        case value
        when Hash
          sorted = value.sort
          # evilution:equivalent: sorted is a fresh array, and each pair becomes a string, so map! and flat_map are map
          pairs = sorted.map { |key, item| pair(key, item) }
          "{#{pairs.join(',')}}"
        when Array
          # evilution:equivalent: value is a fresh parsed copy, and each item becomes a string, so map! and flat_map are map
          items = value.map { |item| canonical(item) }
          "[#{items.join(',')}]"
        when String
          string(value)
        when Numeric
          JavaScriptNumber.format(value)
        when nil
          "null"
        when true
          "true"
        when false
          "false"
        end
      end

      def pair(key, item)
        "#{string(key)}:#{canonical(item)}"
      end

      def string(value)
        "\"#{value.gsub(/[\\"]/) { |character| "\\#{character}" }}\""
      end
    end

    # A number as JavaScript's String(number) writes it (ECMA-262,
    # Number::toString), once JSON has made it a double. Ruby and JavaScript
    # both print a float's shortest round-trip digits; only where the point
    # goes and when to use an exponent differ.
    module JavaScriptNumber
      # Where the point can go for JavaScript to write it without an exponent
      PLAIN = (-5..21)

      class << self
        def format(number)
          if number.zero?
            "0"
          else
            float(number.to_f)
          end
        end

        private

        # The shortest digits, and where the point goes: the number is
        # 0.digits times ten to the point
        def float(number)
          sign, digits, _base, point = BigDecimal(number.to_s).split
          if sign.negative?
            "-#{place(digits, point)}"
          else
            place(digits, point)
          end
        end

        def place(digits, point)
          if PLAIN.cover?(point)
            plain(digits, point)
          else
            exponential(digits, point - 1)
          end
        end

        def plain(digits, point)
          if digits.length <= point
            digits.ljust(point, "0")
          elsif point.positive?
            digits.insert(point, ".")
          else
            "0.#{'0' * -point}#{digits}"
          end
        end

        def exponential(digits, exponent)
          if digits.length > 1
            digits.insert(1, ".")
          end
          if exponent.negative?
            "#{digits}e-#{-exponent}"
          else
            "#{digits}e+#{exponent}"
          end
        end
      end
    end
  end
end
