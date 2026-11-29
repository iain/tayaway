# frozen_string_literal: true

# Route files use `# typed: false` because Roda's DSL (hash_path, r.get,
# r.post, etc.) cannot be statically typed by Sorbet. This is an intentional
# exception to the project-wide `# typed: true` convention. See CLAUDE.md.

class App
  # POST /api/sync/reports - batched sync health reports from a client
  # (SYNC-G-1102)
  hash_branch("api", "sync") do |r|
    user = require_auth

    r.post "reports" do
      Sync::RecordReports.call(
        user_id: user.id,
        client_id: r.params["clientId"],
        protocol_version: ClientProtocol.parse(r.env["HTTP_X_CLIENT_VERSION"]),
        reports: r.params["reports"]
      )
      response.status = 204
      ""
    end
  end
end
