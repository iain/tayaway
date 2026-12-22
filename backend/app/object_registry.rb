# frozen_string_literal: true

# Central registry of all pool object types. Single source of truth used by
# the change log (Sync::ChangeLog, the coverage spec), Sync::WorkspaceSync,
# and PoolSerializer.
#
# `audience` is used by WorkspaceSync to decide what's included in the
# snapshot behind a workspace's reset:
#   :workspace — owned by the workspace; included in WorkspaceSync.
#   :user      — owned by a single user; not part of WorkspaceSync.
#                User-audience types may have `policy: nil` because the
#                recipient is the audience and there's no per-viewer
#                permission diff to compute.
#
# `core` marks the types a first load sends first (Sync::Prioritize): what
# most screens hang off.
#
# `windowed` marks the types whose snapshot holds only the newest objects,
# while clients load older ones on demand. The two never match on them, so the
# divergence check (Sync::Pull) leaves them out. Clients leave the same types
# out by name (verifiedObjectsIn in websocket.ts), so marking another type
# needs a client change behind a protocol version.
module ObjectRegistry
  class Entry
    attr_reader :key, :model, :client_type, :policy, :serializer_class, :audience, :merge_rules, :core, :windowed

    def initialize(
      key:,
      model:,
      client_type:,
      policy:,
      serializer_class:,
      audience: :workspace,
      core: false,
      windowed: false,
      merge: MergeRules::DEFAULT
    )
      @key = key
      @model = model
      @client_type = client_type
      @policy = policy
      @serializer_class = serializer_class
      @audience = audience
      @core = core
      @windowed = windowed
      @merge_rules = MergeRules.validate!(MergeRules::DEFAULT.merge(merge), minimum: ClientProtocol::MIN_SUPPORTED_VERSION)
    end

    def model_class
      Object.const_get(@model)
    end

    def workspace_audience?
      @audience == :workspace
    end

    def user_audience?
      @audience == :user
    end
  end

  TYPES = [
    Entry.new(key: "event", model: "Event", client_type: "event", policy: "EventPolicy", serializer_class: EventSerializer, core: true,
              merge: { groups: [%i[start_date end_date], %i[location_name location_coordinates]] }
    ),
    Entry.new(key: "workspace", model: "Workspace", client_type: "workspace", policy: "WorkspacePolicy", serializer_class: WorkspaceSerializer, core: true),
    # Memberships are logged in the workspace's scope and in the member's
    # own, with the workspace row (migration 057), so a new member's list
    # gets the workspace and a removed member's loses it.
    Entry.new(key: "member", model: "WorkspaceMembership", client_type: "member", policy: "MemberPolicy", serializer_class: MemberSerializer, core: true),
    Entry.new(key: "date_poll", model: "DatePoll", client_type: "datePoll", policy: "DatePollPolicy", serializer_class: DatePollSerializer),
    Entry.new(key: "date_range", model: "DateRange", client_type: "dateRange", policy: "DateRangePolicy", serializer_class: DateRangeSerializer),
    Entry.new(key: "vote", model: "Vote", client_type: "vote", policy: "VotePolicy", serializer_class: VoteSerializer),
    Entry.new(key: "attendance", model: "Attendance", client_type: "attendance", policy: "AttendancePolicy", serializer_class: AttendanceSerializer),
    Entry.new(key: "guest", model: "Guest", client_type: "guest", policy: "GuestPolicy", serializer_class: GuestSerializer),
    Entry.new(key: "task_list", model: "TaskList", client_type: "taskList", policy: "TaskListPolicy", serializer_class: TaskListSerializer),
    Entry.new(key: "task_item", model: "TaskItem", client_type: "taskItem", policy: "TaskItemPolicy", serializer_class: TaskItemSerializer,
              merge: { groups: [%i[task_list_id position]] }
    ),
    Entry.new(key: "expense", model: "Expense", client_type: "expense", policy: "ExpensePolicy", serializer_class: ExpenseSerializer),
    Entry.new(key: "settlement", model: "Settlement", client_type: "settlement", policy: "SettlementPolicy", serializer_class: SettlementSerializer),
    Entry.new(key: "settlement_transfer", model: "SettlementTransfer", client_type: "settlementTransfer", policy: "SettlementTransferPolicy", serializer_class: SettlementTransferSerializer),
    Entry.new(key: "chore_roster", model: "ChoreRoster", client_type: "choreRoster", policy: "ChoreRosterPolicy", serializer_class: ChoreRosterSerializer),
    Entry.new(key: "chore", model: "Chore", client_type: "chore", policy: "ChorePolicy", serializer_class: ChoreSerializer),
    Entry.new(key: "chore_assignment", model: "ChoreAssignment", client_type: "choreAssignment", policy: "ChoreAssignmentPolicy", serializer_class: ChoreAssignmentSerializer),
    Entry.new(key: "workspace_invite", model: "WorkspaceInvite", client_type: "workspaceInvite", policy: "WorkspaceInvitePolicy", serializer_class: WorkspaceInviteSerializer),
    Entry.new(key: "expense_participant", model: "ExpenseParticipant", client_type: "expenseParticipant", policy: "ExpenseParticipantPolicy", serializer_class: ExpenseParticipantSerializer),
    Entry.new(key: "notification", model: "Notification", client_type: "notification",
              policy: nil, serializer_class: NotificationSerializer,
              audience: :user, core: true, windowed: true
    ),
    # A reminder is personal: only the person who set it receives it.
    Entry.new(key: "task_alert", model: "TaskAlert", client_type: "taskAlert",
              policy: nil, serializer_class: TaskAlertSerializer,
              audience: :user
    )
  ].freeze

  BY_KEY = TYPES.each_with_object({}) { |t, h| h[t.key] = t }.freeze
  BY_CLIENT_TYPE = TYPES.each_with_object({}) { |t, h| h[t.client_type] = t }.freeze
  CORE_CLIENT_TYPES = TYPES.select(&:core).map(&:client_type).freeze
end
