# frozen_string_literal: true

# Route files use `# typed: false` because Roda's DSL (hash_path, r.get,
# r.post, etc.) cannot be statically typed by Sorbet. This is an intentional
# exception to the project-wide `# typed: true` convention. See CLAUDE.md.

class App
  hash_branch("api", "expenses") do |r|
    require_auth

    # GET /api/expenses?event_id=xxx - List expenses for an event
    r.is do
      r.get do
        event_id = r.params["event_id"]

        unless event_id
          response.status = 400
          next { error: "event_id is required" }
        end

        event = Event.find(event_id)
        unless event && member_of_workspace?(event.workspace_id)
          response.status = 403
          next { error: "Access denied" }
        end

        expenses = Expense.for_event(event_id)
        pool = PoolSerializer.new(membership: current_membership)
        pool.add(:expense, expenses)

        response.status = 200
        { objects: pool.to_a }
      end

      # POST /api/expenses - Create a new expense
      r.post do
        event_id = r.params["event_id"]

        unless event_id
          response.status = 400
          next { error: "event_id is required" }
        end

        event = Event.find(event_id)
        unless event && member_of_workspace?(event.workspace_id)
          response.status = 403
          next { error: "Access denied" }
        end

        amount_param = r.params["amount"]
        amount = amount_param ? amount_param.to_f : nil

        participant_ids = r.params["participant_ids"]
        participant_ids = Array(participant_ids) if participant_ids

        participants_param = r.params["participants"]
        participants = participants_param.is_a?(Array) ? participants_param : nil

        result = Expenses::Create.call(
          event_id: event_id,
          membership: current_membership,
          user_id: r.params["user_id"] || current_membership.user_id,
          workspace_id: event.workspace_id,
          description: r.params["description"]&.strip,
          amount: amount,
          start_date: r.params["start_date"]&.strip,
          end_date: r.params["end_date"]&.strip,
          id: r.params["id"],
          participant_ids: participant_ids,
          participants: participants
        )
        handle_result(result, success_status: 201)
      end
    end

    # /api/expenses/:id routes
    r.on String do |id|
      find_result = Expense.find_result(id)
      unless find_result.success?
        error = find_result.failure
        response.status = error.http_status
        next error.to_api_hash
      end
      expense = find_result.value!

      event = Event.find(expense.event_id)
      unless event && member_of_workspace?(event.workspace_id)
        response.status = 403
        next { error: "Access denied" }
      end

      # PUT /api/expenses/:id - Update an expense, by any member of its workspace
      r.put do
        amount_param = r.params["amount"]
        amount = amount_param ? amount_param.to_f : nil

        participant_ids = r.params["participant_ids"]
        participant_ids = Array(participant_ids) if participant_ids

        participants_param = r.params["participants"]
        participants = participants_param.is_a?(Array) ? participants_param : nil

        seen_param = r.params["seen_participants"]
        seen_participants = seen_param.is_a?(Array) ? seen_param : nil

        result = Expenses::Update.call(
          expense_id: expense.id,
          membership: current_membership,
          workspace_id: event.workspace_id,
          description: r.params["description"]&.strip,
          amount: amount,
          start_date: r.params["start_date"]&.strip,
          end_date: r.params["end_date"]&.strip,
          participant_ids: participant_ids,
          participants: participants,
          seen_participants: seen_participants
        )
        handle_result(result)
      end

      # DELETE /api/expenses/:id - Delete an expense, by any member of its workspace
      r.delete do
        result = Expenses::Delete.call(
          expense_id: expense.id,
          membership: current_membership,
          workspace_id: event.workspace_id
        )
        handle_result(result)
      end

      r.on "revert" do
        r.post do
          result = Expenses::Revert.call(
            expense_id: expense.id,
            membership: current_membership,
            workspace_id: event.workspace_id
          )
          handle_result(result, success_status: 201)
        end
      end
    end
  end
end
