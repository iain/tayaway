# frozen_string_literal: true

# Logger formatters for APP_LOGGER. Extracted so they can be exercised in
# tests, and so the request-id tagging logic lives in one place rather
# than being duplicated across the production and development branches.
module LogFormatter
  # Structured: one JSON object per line. Includes request_id when the
  # surrounding code set one via RequestContext, so log aggregation can
  # group all lines from a single request without us having to remember
  # to interpolate the id at every call site.
  JSON_FORMATTER = proc do |severity, time, _progname, msg|
    # JSON.generate fails on bytes that aren't UTF-8, and a log line may not
    # fail the request it's about
    message = msg.to_s.dup.force_encoding(Encoding::UTF_8).scrub
    payload = { timestamp: time.utc.iso8601(3), level: severity, message: message }
    request_id = RequestContext.request_id
    payload[:request_id] = request_id if request_id
    # "<client>:<mutation>" for a queued command, to trace it end to end
    # (SYNC-G-1104)
    mutation = RequestContext.sync_mutation
    payload[:mutation] = mutation if mutation
    JSON.generate(payload) + "\n"
  end

  # Human-readable single line with bracketed prefixes:
  # `[INFO] [req=abc] message`. The DEBUG level drops its label entirely
  # (debug lines tend to be noisy enough already), and the request_id
  # prefix only appears when one is set.
  TAGGED_FORMATTER = proc do |severity, _time, _progname, msg|
    level_label = severity == "DEBUG" ? "" : "[#{severity}] "
    request_id = RequestContext.request_id
    request_label = request_id ? "[req=#{request_id}] " : ""
    "#{level_label}#{request_label}#{msg}\n"
  end

  class << self
    def json = JSON_FORMATTER
    def tagged = TAGGED_FORMATTER
  end
end
