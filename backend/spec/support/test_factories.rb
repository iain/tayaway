# frozen_string_literal: true

require "securerandom"

module TestFactories
  class << self
    def user(email: nil, name: "Test User", id: SecureRandom.uuid)
      email ||= "user#{next_sequence(:user)}@example.com"
      now = Time.now
      DB[:users].insert(
        id: id,
        email: email,
        name: name,
        created_at: now,
        updated_at: now
      )
      DB[:users].where(id: id).first
    end

    def workspace(name: nil, id: SecureRandom.uuid)
      name ||= "Workspace #{next_sequence(:workspace)}"
      now = Time.now
      DB[:workspaces].insert(
        id: id,
        name: name,
        created_at: now,
        updated_at: now
      )
      DB[:workspaces].where(id: id).first
    end

    def workspace_membership(workspace: nil, user: nil, role: "member", id: SecureRandom.uuid)
      workspace ||= self.workspace
      user ||= self.user
      now = Time.now
      DB[:workspace_memberships].insert(
        id: id,
        workspace_id: workspace[:id],
        user_id: user[:id],
        role: role,
        created_at: now
      )
      DB[:workspace_memberships].where(id: id).first
    end

    def event(workspace: nil, user: nil, name: nil, description: "Test description", id: SecureRandom.uuid)
      workspace ||= self.workspace
      user ||= self.user
      name ||= "Event #{next_sequence(:event)}"
      now = Time.now
      DB[:events].insert(
        id: id,
        workspace_id: workspace[:id],
        user_id: user[:id],
        name: name,
        description: description,
        created_at: now,
        updated_at: now
      )
      DB[:events].where(id: id).first
    end

    def date_poll(event: nil, deadline: Time.now + (7 * 24 * 60 * 60), selected_date_range_id: nil, closed_at: nil, id: SecureRandom.uuid)
      event ||= self.event
      now = Time.now
      DB[:date_polls].insert(
        id: id,
        event_id: event[:id],
        deadline: deadline,
        selected_date_range_id: selected_date_range_id,
        closed_at: closed_at,
        created_at: now,
        updated_at: now
      )
      DB[:date_polls].where(id: id).first
    end

    def date_range(date_poll: nil, start_date: Date.today, end_date: Date.today + 7, id: SecureRandom.uuid)
      date_poll ||= self.date_poll
      now = Time.now
      DB[:date_ranges].insert(
        id: id,
        date_poll_id: date_poll[:id],
        start_date: start_date,
        end_date: end_date,
        created_at: now,
        updated_at: now
      )
      DB[:date_ranges].where(id: id).first
    end

    def vote(date_range: nil, user: nil, response: "yes", comment: nil, id: SecureRandom.uuid)
      date_range ||= self.date_range
      user ||= self.user
      now = Time.now
      DB[:votes].insert(
        id: id,
        date_range_id: date_range[:id],
        user_id: user[:id],
        response: response,
        comment: comment,
        created_at: now,
        updated_at: now
      )
      DB[:votes].where(id: id).first
    end

    def guest(workspace: nil, name: nil, placeholder: false, created_by: nil, id: SecureRandom.uuid)
      workspace ||= self.workspace
      name ||= "Guest #{next_sequence(:guest)}"
      now = Time.now
      DB[:guests].insert(
        id: id,
        workspace_id: workspace[:id],
        name: name,
        placeholder: placeholder,
        created_by_user_id: created_by&.[](:id),
        created_at: now,
        updated_at: now
      )
      DB[:guests].where(id: id).first
    end

    def attendance(event: nil, user: nil, guest: nil, host: nil, status: "going", days: nil, created_by: nil, id: SecureRandom.uuid)
      event ||= self.event
      user ||= self.user if guest.nil?
      host ||= self.user if guest
      now = Time.now
      DB[:attendances].insert(
        id: id,
        event_id: event[:id],
        user_id: user&.[](:id),
        guest_id: guest&.[](:id),
        host_user_id: host&.[](:id),
        status: status,
        days: days && Sequel.pg_jsonb(days.map { |d| d.is_a?(Date) ? d.iso8601 : d }),
        created_by_user_id: created_by&.[](:id),
        created_at: now,
        updated_at: now
      )
      DB[:attendances].where(id: id).first
    end

    def task_list(workspace: nil, user: nil, name: nil, id: SecureRandom.uuid)
      workspace ||= self.workspace
      user ||= self.user
      name ||= "Task List #{next_sequence(:task_list)}"
      now = Time.now
      DB[:task_lists].insert(
        id: id,
        workspace_id: workspace[:id],
        user_id: user[:id],
        name: name,
        created_at: now,
        updated_at: now
      )
      DB[:task_lists].where(id: id).first
    end

    def task_item(task_list: nil, user: nil, content: nil, completed_at: nil, position: nil, id: SecureRandom.uuid)
      task_list ||= self.task_list
      user ||= self.user
      content ||= "Item #{next_sequence(:task_item)}"
      position ||= (DB[:task_items].where(task_list_id: task_list[:id]).max(:position) || 0.0) + 1.0
      now = Time.now
      DB[:task_items].insert(
        id: id,
        task_list_id: task_list[:id],
        user_id: user[:id],
        content: content,
        completed_at: completed_at,
        position: position,
        created_at: now,
        updated_at: now
      )
      DB[:task_items].where(id: id).first
    end

    # A member's reminder on a task: they must be a member of its workspace
    def task_alert(task_item: nil, user: nil, offset: "-PT15M", id: SecureRandom.uuid)
      task_item ||= self.task_item
      workspace_id = DB[:task_lists].where(id: task_item[:task_list_id]).get(:workspace_id)
      user_id =
        if user
          user[:id]
        else
          DB[:workspace_memberships].where(workspace_id: workspace_id).get(:user_id)
        end
      DB[:task_alerts].insert(
        id: id,
        user_id: user_id,
        workspace_id: workspace_id,
        task_item_id: task_item[:id],
        trigger: Sequel.pg_jsonb({ "@type" => "OffsetTrigger", "offset" => offset, "relativeTo" => "end" })
      )
      DB[:task_alerts].where(id: id).first
    end

    def chore_roster(event: nil, user: nil, id: SecureRandom.uuid)
      event ||= self.event
      user ||= self.user
      now = Time.now
      DB[:chore_rosters].insert(
        id: id,
        event_id: event[:id],
        user_id: user[:id],
        created_at: now,
        updated_at: now
      )
      DB[:chore_rosters].where(id: id).first
    end

    def chore(chore_roster: nil, name: nil, people_per_day: 1, position: nil, time: nil, id: SecureRandom.uuid)
      chore_roster ||= self.chore_roster
      name ||= "Chore #{next_sequence(:chore)}"
      position ||= (DB[:chores].where(chore_roster_id: chore_roster[:id]).max(:position) || 0.0) + 1.0
      now = Time.now
      DB[:chores].insert(
        id: id,
        chore_roster_id: chore_roster[:id],
        name: name,
        people_per_day: people_per_day,
        position: position,
        time: time,
        created_at: now,
        updated_at: now
      )
      DB[:chores].where(id: id).first
    end

    def chore_assignment(chore: nil, user: nil, attendance: nil, date: Date.today, pinned: false, note: nil, id: SecureRandom.uuid)
      chore ||= self.chore
      # A guest attendance's row has no mirrored user; member rows default one.
      user ||= self.user if attendance.nil? || attendance[:user_id]
      now = Time.now
      DB[:chore_assignments].insert(
        id: id,
        chore_id: chore[:id],
        user_id: user&.[](:id),
        attendance_id: attendance&.[](:id),
        date: date,
        pinned: pinned,
        note: note,
        created_at: now,
        updated_at: now
      )
      DB[:chore_assignments].where(id: id).first
    end

    def expense(event: nil, user: nil, amount: 10, description: nil, id: SecureRandom.uuid)
      event ||= self.event
      user ||= self.user
      description ||= "Expense #{next_sequence(:expense)}"
      now = Time.now
      DB[:expenses].insert(
        id: id,
        event_id: event[:id],
        user_id: user[:id],
        amount: amount,
        description: description,
        start_date: Date.today,
        end_date: Date.today,
        created_at: now,
        updated_at: now
      )
      DB[:expenses].where(id: id).first
    end

    def expense_participant(expense: nil, user: nil, factor: 1, id: SecureRandom.uuid)
      expense ||= self.expense
      user ||= self.user
      now = Time.now
      DB[:expense_participants].insert(
        id: id,
        expense_id: expense[:id],
        user_id: user[:id],
        factor: factor,
        created_at: now,
        updated_at: now
      )
      DB[:expense_participants].where(id: id).first
    end

    def settlement(event: nil, user: nil, previous: nil, id: SecureRandom.uuid)
      event ||= self.event
      user ||= self.user
      now = Time.now
      DB[:settlements].insert(id: id, event_id: event[:id], user_id: user[:id], previous_settlement_id: previous&.[](:id),
                              created_at: now, updated_at: now
      )
      DB[:settlements].where(id: id).first
    end

    def settlement_transfer(settlement: nil, from_user: nil, to_user: nil, amount: 10, paid_at: nil, id: SecureRandom.uuid)
      settlement ||= self.settlement
      from_user ||= self.user
      now = Time.now
      DB[:settlement_transfers].insert(
        id: id,
        settlement_id: settlement[:id],
        from_user_id: from_user[:id],
        to_user_id: to_user&.[](:id),
        amount: amount,
        paid_at: paid_at,
        paid_by_user_id: paid_at && from_user[:id],
        created_at: now,
        updated_at: now
      )
      DB[:settlement_transfers].where(id: id).first
    end

    def workspace_invite(workspace: nil, invited_by: nil, email: nil, name: nil, token: SecureRandom.hex(32), expires_at: Time.now + (7 * 24 * 60 * 60), accepted_at: nil, last_reminded_at: nil, id: SecureRandom.uuid)
      workspace ||= self.workspace
      invited_by ||= self.user
      email ||= "invite#{next_sequence(:workspace_invite)}@example.com"
      now = Time.now
      DB[:workspace_invites].insert(
        id: id,
        workspace_id: workspace[:id],
        invited_by: invited_by[:id],
        email: email,
        name: name,
        token: Auth::Token.digest(token),
        expires_at: expires_at,
        accepted_at: accepted_at,
        last_reminded_at: last_reminded_at,
        created_at: now,
        updated_at: now
      )
      DB[:workspace_invites].where(id: id).first
    end

    def notification(user: nil, workspace: nil, kind: "expense_added", data: { "title" => "test", "body" => "test" }, read_at: nil, id: SecureRandom.uuid)
      user ||= self.user
      now = Time.now
      DB[:notifications].insert(
        id: id,
        user_id: user[:id],
        workspace_id: workspace&.dig(:id),
        kind: kind,
        data: Sequel.pg_jsonb(data),
        read_at: read_at,
        created_at: now,
        updated_at: now
      )
      DB[:notifications].where(id: id).first
    end

    def session(user: nil, token: SecureRandom.hex(32), expires_at: Time.now + Session::EXPIRY_SECONDS, id: SecureRandom.uuid)
      user ||= self.user
      now = Time.now
      DB[:sessions].insert(
        id: id,
        user_id: user[:id],
        token: Auth::Token.digest(token),
        expires_at: expires_at,
        created_at: now
      )
      DB[:sessions].where(id: id).first.merge(token: token)
    end

    def admin_credential(nickname: "Test Key", external_id: SecureRandom.hex(16))
      id = Admin::State.db[:admin_credentials].insert(
        external_id: external_id,
        public_key: "test-public-key",
        sign_count: 0,
        nickname: nickname,
        created_at: Time.now
      )
      Admin::State.db[:admin_credentials].where(id: id).first
    end

    def admin_session(credential_id: nil, token: SecureRandom.hex(32), expires_at: Time.now + AdminSession::EXPIRY_SECONDS)
      credential_id ||= admin_credential[:id]
      id = Admin::State.db[:admin_sessions].insert(
        credential_id: credential_id,
        token: Auth::Token.digest(token),
        expires_at: expires_at,
        created_at: Time.now
      )
      Admin::State.db[:admin_sessions].where(id: id).first.merge(token: token)
    end

    class TokenResult
      attr_reader :token

      def initialize(token:)
        @token = token
      end
    end

    class LoginTokenResult
      attr_reader :token, :record

      def initialize(token:, record:)
        @token = token
        @record = record
      end
    end

    class EmailChangeTokenResult
      attr_reader :token, :record

      def initialize(token:, record:)
        @token = token
        @record = record
      end
    end

    def ws_ticket(session: nil, user: nil, token: SecureRandom.hex(32), expires_at: Time.now + WsTicket::EXPIRY_SECONDS, used_at: nil, id: SecureRandom.uuid)
      session ||= self.session(user: user || self.user)
      now = Time.now
      DB[:ws_tickets].insert(
        id: id,
        session_id: session[:id],
        token: Auth::Token.digest(token),
        expires_at: expires_at,
        used_at: used_at,
        created_at: now
      )
      TokenResult.new(token: token)
    end

    def login_link_token(user: nil, token: SecureRandom.hex(32), email: nil, expires_at: Time.now + (15 * 60), used_at: nil, id: SecureRandom.uuid)
      user ||= self.user
      email ||= user[:email]
      now = Time.now
      DB[:login_link_tokens].insert(
        id: id,
        user_id: user[:id],
        token: Auth::Token.digest(token),
        email: email,
        expires_at: expires_at,
        used_at: used_at,
        created_at: now
      )
      record = LoginLinkToken.find(id)
      LoginTokenResult.new(token:, record:)
    end

    def email_change_token(user: nil, token: SecureRandom.hex(32), email: nil, new_email: nil, expires_at: Time.now + (15 * 60), used_at: nil, id: SecureRandom.uuid)
      user ||= self.user
      email ||= user[:email]
      new_email ||= "new#{next_sequence(:email_change)}@example.com"
      now = Time.now
      DB[:email_change_tokens].insert(
        id: id,
        user_id: user[:id],
        token: Auth::Token.digest(token),
        email: email,
        new_email: new_email,
        expires_at: expires_at,
        used_at: used_at,
        created_at: now
      )
      record = EmailChangeToken.find(id)
      EmailChangeTokenResult.new(token:, record:)
    end

    def passkey_credential(user: nil, external_id: nil, public_key: nil, sign_count: 0, aaguid: nil, name: nil, id: SecureRandom.uuid)
      user ||= self.user
      external_id ||= SecureRandom.urlsafe_base64(32)
      public_key ||= SecureRandom.urlsafe_base64(64)
      now = Time.now
      DB[:passkey_credentials].insert(
        id: id,
        user_id: user[:id],
        external_id: external_id,
        public_key: public_key,
        sign_count: sign_count,
        aaguid: aaguid,
        name: name,
        created_at: now
      )
      DB[:passkey_credentials].where(id: id).first
    end

    def audit_log_entry(workspace: nil, actor_user: nil, service: "Events::Update", outcome: "success",
                        subject_type: nil, subject_id: nil, error_code: nil, error_message: nil,
                        action_params: {}, request_id: nil, created_at: Time.now, id: SecureRandom.uuid)
      DB[:audit_log_entries].insert(
        id: id,
        actor_kind: actor_user ? "user" : "system",
        actor_user_id: actor_user&.[](:id),
        workspace_id: workspace&.[](:id),
        service: service,
        subject_type: subject_type,
        subject_id: subject_id,
        outcome: outcome,
        error_code: error_code,
        error_message: error_message,
        action_params: Sequel.pg_jsonb(action_params),
        request_id: request_id,
        created_at: created_at
      )
      DB[:audit_log_entries].where(id: id).first
    end

    def reset_sequences!
      @sequences = {}
    end

    private

    def next_sequence(name)
      @sequences ||= {}
      @sequences[name] ||= 0
      @sequences[name] += 1
    end
  end
end
