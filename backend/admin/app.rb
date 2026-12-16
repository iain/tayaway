# frozen_string_literal: true

require "roda"

# The operator-only maintenance site (doc/admin.md). Runs as its own
# falcon-host process (admin/falcon.rb) behind an mTLS-gated Caddy vhost —
# it is never routed from the main app, and the main app never routes here.
#
# Server-rendered on purpose: no build step, no service worker, no offline
# queue — the PWA machinery that makes the main frontend resilient is all
# liability in a break-glass tool.
class AdminApp < Roda
  include ResultHandler

  plugin :json
  plugin :json_parser, content_type_regexp: /\Aapplication\/json\b/i
  plugin :cookies
  plugin :render, views: File.expand_path("views", __dir__), escape: true
  # The stylesheets have stable, undigested filenames, and `default_headers`
  # doesn't reach these responses — Rack::Files builds its own. Without an
  # explicit header the browser caches admin.css off its Last-Modified alone and
  # never revalidates, so a restyle renders as the old CSS over the new markup
  # until someone thinks to hard-reload. `no-cache` still permits caching; it
  # just forces the conditional request that Last-Modified answers with a 304.
  plugin :public,
         root: File.expand_path("public", __dir__),
         headers: { "Cache-Control" => "no-cache" }
  # The admin site serves no third-party content and is never embedded;
  # lock the CSP down to same-origin scripts/styles and fetch calls.
  plugin :default_headers,
         "Content-Security-Policy" => "default-src 'none'; script-src 'self'; style-src 'self'; " \
                                      "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
         "X-Content-Type-Options" => "nosniff",
         "X-Frame-Options" => "DENY",
         "Referrer-Policy" => "no-referrer",
         # Dashboard pages are per-session operator data; don't let them sit in
         # a disk cache either.
         "Cache-Control" => "no-cache"
  plugin :error_handler do |e|
    unless APP_CONFIG.test?
      APP_LOGGER.error { "[AdminApp] #{e.class}: #{e.message}\n#{e.backtrace&.first(10)&.join("\n")}" }
    end
    { error: "Internal server error" }
  end

  # __Host- prefix enforces Secure, exact host match, and Path=/ in browsers.
  # Only used in production since __Host- requires HTTPS.
  COOKIE_NAME = APP_CONFIG.production? ? "__Host-admin_session" : "admin_session"

  # Same header contract as the main app, but enforced on every mutating
  # request — all admin mutations go through fetch calls that set it, and
  # SameSite=Strict on the cookie backs it up.
  CSRF_HEADER = "HTTP_X_CSRF_PROTECTION"
  CSRF_MUTATING_METHODS = %w[POST PUT PATCH DELETE].freeze

  def verify_csrf_header!
    return unless CSRF_MUTATING_METHODS.include?(request.request_method)
    return if request.env[CSRF_HEADER] == "1"

    APP_LOGGER.warn do
      "[AdminApp] Missing X-CSRF-Protection header on #{request.request_method} #{request.path_info}"
    end
    request.halt [403, { "content-type" => "application/json" }, ['{"error":"Forbidden"}']]
  end

  def set_admin_cookie(token, expires_at)
    response.set_cookie(
      COOKIE_NAME,
      value: token,
      path: "/",
      httponly: true,
      secure: APP_CONFIG.production?,
      same_site: :strict,
      expires: expires_at
    )
  end

  def clear_admin_cookie
    response.set_cookie(
      COOKIE_NAME,
      value: "",
      path: "/",
      httponly: true,
      secure: APP_CONFIG.production?,
      same_site: :strict,
      expires: Time.at(0)
    )
  end

  # Memoized per request (Roda creates a new instance per request); defined?
  # caches nil results the same way the main app's current_session does.
  def current_admin_session
    return @_current_admin_session if defined?(@_current_admin_session)

    token = request.cookies[COOKIE_NAME]
    @_current_admin_session = token ? AdminSession.find_valid(token) : nil
  end

  # The device (admin credential) behind the current session — the closest
  # thing the admin site has to a "current user": there is exactly one
  # operator, only their devices are distinguishable.
  def current_admin_credential
    return @_current_admin_credential if defined?(@_current_admin_credential)

    session = current_admin_session
    @_current_admin_credential = session ? AdminCredential.find(session.credential_id) : nil
  end

  def enrollment_open?
    !current_admin_session.nil? || Admin::State.db[:admin_credentials].empty?
  end

  # View helpers. All timestamps on the dashboard are UTC — one timezone
  # for ops means no DST head-scratchers when correlating with journald.
  def utc(time)
    time&.getutc&.strftime("%Y-%m-%d %H:%M")
  end

  def pretty_json(value)
    JSON.pretty_generate(value)
  end

  def truncate(str, length = 200)
    if str.nil?
      ""
    elsif str.length > length
      "#{str[0, length]}…"
    else
      str
    end
  end

  route do |r|
    verify_csrf_header!

    r.public

    r.on "login" do
      r.is do
        r.get do
          if current_admin_session
            r.redirect "/"
          elsif Admin::State.db[:admin_credentials].empty?
            r.redirect "/enroll"
          else
            view "login"
          end
        end
      end

      r.post "begin" do
        handle_result(Admin::BeginLogin.call)
      end

      r.post "complete" do
        result = Admin::CompleteLogin.call(
          challenge_token: r.params["challengeToken"],
          credential: r.params["credential"]
        )
        if result.success?
          set_admin_cookie(result.value![:token], result.value![:expires_at])
          { message: "ok" }
        else
          handle_result(result)
        end
      end
    end

    r.on "enroll" do
      r.is do
        r.get do
          if enrollment_open?
            view "enroll"
          else
            r.redirect "/login"
          end
        end
      end

      r.post "begin" do
        handle_result(Admin::BeginEnrollment.call(authenticated: !current_admin_session.nil?))
      end

      r.post "complete" do
        handle_result(Admin::CompleteEnrollment.call(
                        challenge_token: r.params["challengeToken"],
                        credential: r.params["credential"],
                        nickname: r.params["nickname"],
                        authenticated: !current_admin_session.nil?
                      )
                     )
      end
    end

    r.post "logout" do
      session = current_admin_session
      unless session
        request.halt [401, { "content-type" => "application/json" }, ['{"error":"Authorization required"}']]
      end

      Admin::State.db[:admin_sessions].where(id: session.id).delete
      clear_admin_cookie
      { message: "Logged out" }
    end

    r.on "jobs" do
      if current_admin_session
        r.get String do |id|
          @job = Admin::Stats.job(id)
          if @job
            view "job"
          else
            response.status = 404
            view "not_found"
          end
        end

        r.get true do
          @state = Admin::Stats::JOB_STATES.include?(r.params["state"]) ? r.params["state"] : "due"
          @counts = Admin::Stats.jobs
          @job_rows = Admin::Stats.job_list(state: @state)
          view "jobs"
        end
      else
        r.redirect "/"
      end
    end

    r.on "security" do
      if current_admin_session
        r.get true do
          @passkeys = AdminCredential.all
          @sessions = AdminSession.active
          view "security"
        end
      else
        r.redirect "/"
      end
    end

    r.on "csp" do
      if current_admin_session
        r.get true do
          @csp_disposition = Admin::Stats::CSP_DISPOSITIONS.include?(r.params["disposition"]) ? r.params["disposition"] : nil
          @csp_summary = Admin::Stats.csp_summary
          @csp_reports = Admin::Stats.csp_reports(disposition: @csp_disposition)
          view "csp"
        end
      else
        r.redirect "/"
      end
    end

    r.on "audit" do
      if current_admin_session
        r.get true do
          @audit_outcome = Admin::Stats::AUDIT_OUTCOMES.include?(r.params["outcome"]) ? r.params["outcome"] : nil
          @audit = Admin::Stats.audit(outcome: @audit_outcome)
          view "audit"
        end
      else
        r.redirect "/"
      end
    end

    r.root do
      if current_admin_session
        @jobs = Admin::Stats.jobs
        @users = Admin::Stats.users
        @versions = Admin::Stats.client_versions
        @sync = Admin::SyncStats.call
        @csp_summary = Admin::Stats.csp_summary
        view "dashboard"
      elsif Admin::State.db[:admin_credentials].empty?
        r.redirect "/enroll"
      else
        r.redirect "/login"
      end
    end
  end
end
