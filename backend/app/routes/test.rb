# frozen_string_literal: true

# Route files use `# typed: false` because Roda's DSL (hash_path, r.get,
# r.post, etc.) cannot be statically typed by Sorbet. This is an intentional
# exception to the project-wide `# typed: true` convention. See CLAUDE.md.

# Test-only endpoints for e2e tests.
# These endpoints should NOT be enabled in production.
class App
  hash_branch("api", "test") do |r|
    unless APP_CONFIG.under_test?
      response.status = 404
      next { error: "Not found" }
    end

    # POST /api/test/session - Create an authenticated session
    r.is "session" do
      r.post do
        result = Test::CreateSession.call(
          email: r.params["email"]&.strip&.downcase,
          name: r.params["name"]&.strip
        )
        if result.success?
          set_session_cookie(result.value![:session_token], Time.now + Session::EXPIRY_SECONDS)
        end
        handle_result(result)
      end
    end

    # POST /api/test/login-link - The magic link the email would carry, so a
    # scenario can sign in through the app's own login flow, as a person
    # does, instead of planting a session cookie (SYNC-S-029)
    r.is "login-link" do
      r.post do
        user = User.find_by_email(r.params["email"]&.strip&.downcase)
        unless user
          response.status = 404
          next { error: "User not found" }
        end

        { loginLink: Auth::CreateLoginLink.send_login_link(user) }
      end
    end

    # POST /api/test/add-member - Directly add a user to a workspace (bypasses invite flow)
    r.is "add-member" do
      r.post do
        email = r.params["email"]&.strip&.downcase
        workspace_id = r.params["workspace_id"]

        user = User.find_by_email(email)
        unless user
          response.status = 404
          next { error: "User not found" }
        end

        now = Time.now
        membership_id = SecureRandom.uuid
        inserted = DB[:workspace_memberships]
                   .returning(:id)
                   .insert_conflict(target: %i[workspace_id user_id])
                   .insert(
                     id: membership_id,
                     workspace_id: workspace_id,
                     user_id: user.id.to_s,
                     role: "member",
                     created_at: now
                   )
                   .first

        if inserted
          response.status = 201
          next { member_id: membership_id }
        end

        existing = WorkspaceMembership.find_by_workspace_and_user(workspace_id, user.id)
        response.status = 200
        { member_id: existing.id.to_s }
      end
    end

    # POST /api/test/remove-member - Take a user out of a workspace. The
    # product can't remove members yet; this is how scenario tests take
    # access away (SYNC-S-005), as an operator would in the database.
    r.is "remove-member" do
      r.post do
        user = User.find_by_email(r.params["email"]&.strip&.downcase)
        membership = user && WorkspaceMembership.find_by_workspace_and_user(r.params["workspace_id"], user.id)
        if membership
          DB[:workspace_memberships].where(id: membership.id.to_s).delete
          response.status = 204
          nil
        else
          response.status = 404
          { error: "Membership not found" }
        end
      end
    end

    # POST /api/test/compact-change-log - Compact the change log as the
    # nightly prune would `days_later` days from now, so a scenario can
    # come back after a long time away (SYNC-S-007)
    r.is "compact-change-log" do
      r.post do
        days_later = Integer(r.params["days_later"])
        Sync::CompactChangeLog.call(now: Time.now + (days_later * 24 * 60 * 60))
        response.status = 204
        nil
      end
    end

    # POST /api/test/restore-backup - What restoring a backup from before
    # the given task items were made looks like to clients (SYNC-S-024):
    # the rows are gone with nothing in the change log about them, and,
    # as the restore runbook does, every scope's epoch is rotated
    r.is "restore-backup" do
      r.post do
        DB.transaction do
          DB.run("SET LOCAL session_replication_role = replica")
          DB[:task_items].where(id: Array(r.params["task_item_ids"])).delete
        end
        DB[:sync_scopes].update(epoch: Sequel.function(:gen_random_uuid))
        response.status = 204
        nil
      end
    end

    # POST /api/test/force-reset - What an operator's console reset of one
    # user does (SYNC-G-805): every scope of theirs resets on its next sync
    r.is "force-reset" do
      r.post do
        Sync::ForceReset.user(r.params["user_id"])
        response.status = 204
        nil
      end
    end

    # PUT /api/test/workspace - Rename a workspace. Lets e2e tests give
    # workspaces distinguishable names when they need to assert on the
    # workspace selector UI.
    r.is "workspace" do
      r.put do
        workspace_id = r.params["workspace_id"]
        name = r.params["name"]&.strip

        if workspace_id.nil? || name.nil? || name.empty?
          response.status = 400
          next { error: "workspace_id and name are required" }
        end

        updated = DB[:workspaces]
                  .where(id: workspace_id)
                  .update(name: name, updated_at: Time.now)

        if updated.zero?
          response.status = 404
          next { error: "Workspace not found" }
        end

        { ok: true }
      end
    end

    # POST /api/test/reset - Truncate all tables
    r.is "reset" do
      r.post do
        DB.run("TRUNCATE votes, date_ranges, date_polls, events, sessions, login_link_tokens, workspace_invites, workspace_memberships, workspaces, users CASCADE")

        response.status = 200
        { message: "Database reset" }
      end
    end

    # POST /api/test/dispatch-test-push - Fire one synthetic push delivery
    # to the current user's stored subscriptions. Used by the push smoke
    # test to drive a real round-trip from web-push to a fake push service
    # the test stands up locally. Bypasses the job queue (which only runs
    # under falcon-host, not `falcon serve` as the e2e backend does) and
    # signs/sends inline.
    r.is "dispatch-test-push" do
      r.post do
        user = current_user
        unless user
          response.status = 401
          next { error: "Not authenticated" }
        end

        payload = JSON.generate(
          title: "Smoke Test",
          body: "Hello from the e2e push smoke test",
          href: "/"
        )

        begin
          PushSubscription.for_user(user.id).each do |sub|
            Notifications::Channels::Push.deliver_now(
              endpoint: sub.endpoint,
              p256dh_key: sub.p256dh_key,
              auth_key: sub.auth_key,
              vapid_public_key: sub.vapid_public_key,
              payload: payload
            )
          end
          { ok: true }
        rescue StandardError => e
          response.status = 500
          { error: "#{e.class}: #{e.message}", backtrace: e.backtrace&.first(5) }
        end
      end
    end

    # GET /api/test/sync-reports - The sync health reports stored for the
    # current user, as the server kept them. Lets the sync simulation check
    # that what a client reports arrives (SYNC-G-1102).
    r.is "sync-reports" do
      r.get do
        user = current_user
        unless user
          response.status = 401
          next { error: "Not authenticated" }
        end

        reports = DB[:sync_client_reports].where(user_id: user.id.to_s).order(:id)
                                          .select_map(%i[kind details protocol_version])
        { reports: reports.map { |kind, details, protocol| { kind: kind, details: details, protocol: protocol } } }
      end
    end
  end
end
