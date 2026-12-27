# frozen_string_literal: true

# Every env var the backend reads, declared in one place. The DSL is
# defined in `lib/config.rb`; this file is data.

APP_CONFIG = Config.define do |c|
  c.optional :app_env, env: "MISE_ENV", type: :enum, values: Config::APP_ENVS, default: "development",
             description: "Application environment"

  c.required :database_url, secret: true,
             description: "Postgres connection URL"
  c.required :app_secret, type: :base64, secret: true,
             description: "Session/cookie signing key (base64-encoded raw bytes)"
  c.optional :user_data_key, type: :base64, min: 32, secret: true,
             description: "Key that encrypts users' personal data (base64-encoded raw bytes). " \
                          "Until it is set, APP_SECRET does; once used, it can't be removed"
  c.required :frontend_url, production_only: true, type: :url, dev_default: "http://localhost:5173",
             description: "Public URL of the SPA — used in email links and WebAuthn config"

  c.optional :database_pool_size, type: :int, default: 16, min: 1,
             description: "Sequel max_connections per worker"
  c.optional :web_concurrency, type: :int, default: 1, min: 1,
             description: "Falcon web worker count"
  c.optional :job_concurrency, type: :int, default: 1, min: 1,
             description: "Falcon jobs worker count"
  c.optional :falcon_url, type: :url, default: "http://localhost:9292",
             description: "Falcon bind URL"
  c.optional :static_dir, type: :path,
             description: "Override for the frontend dist directory"
  c.optional :audit_log_retention_days, type: :int, default: 365, min: 1,
             description: "Audit log retention (days)"
  c.optional :personal_sync_notification_limit, type: :int, default: 50, min: 1,
             description: "Max notifications included in the WS handshake personal-sync payload"
  c.optional :webauthn_extra_origins, type: :csv, default: [],
             description: "Extra WebAuthn origins (CSV)"
  c.optional :admin_origin, type: :url, default: "http://localhost:9393",
             description: "Origin the operator's browser uses for the admin site — WebAuthn RP ID is its host"
  c.optional :admin_state_path, type: :path,
             description: "SQLite file for admin credentials/sessions — defaults to tmp/admin_state.<env>.db"
  c.optional :admin_database_url, secret: true,
             description: "Postgres URL for admin dashboard reads (read-only role) — falls back to DATABASE_URL"
  c.optional :admin_falcon_url, type: :url, default: "http://localhost:9393",
             description: "Admin Falcon bind URL"
  c.optional :git_sha,
             description: "Build SHA — env (set at image build) or git rev-parse"

  c.feature :push, requires: %i[vapid_public_key vapid_private_key],
            description: "Web push notifications" do |f|
    f.optional :vapid_public_key, description: "Web push public VAPID key"
    f.optional :vapid_private_key, secret: true, description: "Web push private VAPID key"
    f.optional :vapid_subject, default: "mailto:noreply@tayaway.nl",
               description: "RFC 8292 subject — contact for push providers"
  end

  c.feature :previous_push_keys, requires: %i[previous_vapid_public_key previous_vapid_private_key],
            description: "Reaching push subscriptions made for the VAPID keys before the current ones" do |f|
    f.optional :previous_vapid_public_key, description: "Web push public VAPID key before the current one"
    f.optional :previous_vapid_private_key, secret: true, description: "Web push private VAPID key before the current one"
  end

  c.feature :smtp, requires: %i[smtp_host smtp_username smtp_password],
            description: "Outbound email via SMTP" do |f|
    f.optional :smtp_host, description: "SMTP host"
    f.optional :smtp_port, type: :int, default: 587, min: 1, max: 65535, description: "SMTP port"
    f.optional :smtp_username, description: "SMTP username"
    f.optional :smtp_password, secret: true, description: "SMTP password"
    f.optional :smtp_domain, default: "tayaway.nl", description: "SMTP HELO domain"
    f.optional :smtp_from_email, type: :email, default: "noreply@tayaway.nl", description: "Default From address"
    f.optional :smtp_from_name, default: "Tayaway", description: "Default From display name"
    f.optional :smtp_reply_to_email, type: :email, description: "Optional Reply-To address"
    f.optional :smtp_unsubscribe_email, type: :email, description: "Optional List-Unsubscribe address"
  end
end
