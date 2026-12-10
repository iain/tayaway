# frozen_string_literal: true

# Rack middleware that tells every HTTP and service-worker cache never to
# answer for the API: a stale read or a replayed mutation answer, which
# confirms the mutation, would hide the server's state (SYNC-G-1012).
#
# Middleware, like SecurityHeaders, so it also covers the `request.halt`
# triplets of every auth, CSRF and protocol-version refusal, which never
# touch Roda's response object. A route that sets a stricter rule keeps it.
class ApiCacheControl
  def initialize(app)
    @app = app
  end

  def call(env)
    status, headers, body = @app.call(env)
    if Rack::Request.new(env).path_info.start_with?("/api")
      headers["cache-control"] ||= "no-store"
    end
    [status, headers, body]
  end
end
