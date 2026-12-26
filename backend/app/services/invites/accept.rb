# frozen_string_literal: true

module Invites
  # Service to accept a workspace invitation.
  # Creates user and membership if needed, marks invite accepted, sends login link.
  module Accept
    class << self
      def call(token_jwt:)
        # Not audited: the actor isn't known until the JWT decodes, and this
        # is really an authentication concern. Picked up when auth gets its
        # own audit pass.
        Success()
          .bind { decode_token(token_jwt) }
          .bind { |decoded| accept(decoded) }
          .bind { |accepted| announce(accepted) }
      end

      private

      def decode_token(token_jwt)
        if token_jwt.nil? || token_jwt.empty?
          return Failure(ServiceError.validation("Token is required"))
        end

        decoded = Auth::Token.decode_invite(token_jwt)
        Success(decoded)
      rescue JWT::ExpiredSignature
        Failure(ServiceError.gone("This invitation has expired"))
      rescue JWT::DecodeError
        Failure(ServiceError.validation("Invalid invitation link"))
      end

      # The login link is part of it, so that when it can't be sent the invite
      # can still be used
      def accept(decoded)
        DB.transaction do
          Success()
            .bind { lock_invite(decoded) }
            .bind { |invite| join(invite) }
            .bind { |accepted| send_login_link(accepted) }
        end
      end

      def lock_invite(decoded)
        token_hash = Auth::Token.digest(decoded[:token])
        invite = WorkspaceInvite.lock_valid(token_hash, decoded[:email])

        if invite
          Success(invite)
        else
          Failure(ServiceError.gone("This invitation is no longer valid"))
        end
      end

      def join(invite)
        now = Time.now
        user = find_or_create_user(invite, now)
        # They can have joined in another way since they were invited
        joined = WorkspaceMembership.find_by_workspace_and_user(invite.workspace_id, user.id).nil?
        create_membership(invite, user, now) if joined
        DB[:workspace_invites].where(id: invite.id).update(accepted_at: now, updated_at: now)

        Success({ invite: invite, user: user, joined: joined })
      end

      # Accepting doesn't sign anyone in, so members need one too
      def send_login_link(accepted)
        Auth::CreateLoginLink.send_login_link(accepted.fetch(:user))
        Success(accepted)
      end

      def announce(accepted)
        invite, user, joined = accepted.values_at(:invite, :user, :joined)

        if joined
          APP_LOGGER.info { "[Invites::Accept] User #{user.id} (#{user.email}) accepted invite to workspace #{invite.workspace_id}" }
          Invites::OnAccepted.call(invite: invite, invitee: user)
          Success({ message: "Invitation accepted. Check your email for a login link." })
        else
          Success({ message: "You are already a member of this workspace. Check your email for a login link." })
        end
      end

      def find_or_create_user(invite, now)
        existing = User.find_by_email(invite.email.to_s)
        if existing
          existing
        else
          user_id = SecureRandom.uuid
          DB[:users].insert(
            id: user_id,
            email: invite.email.to_s,
            name: invite.name,
            created_at: now,
            updated_at: now
          )
          User.find(user_id)
        end
      end

      def create_membership(invite, user, now)
        DB[:workspace_memberships].insert(
          id: SecureRandom.uuid,
          workspace_id: invite.workspace_id.to_s,
          user_id: user.id.to_s,
          role: "member",
          created_at: now
        )
      end
    end
  end
end
