# frozen_string_literal: true

# Route files use `# typed: false` because Roda's DSL (hash_path, r.get,
# r.post, etc.) cannot be statically typed by Sorbet. This is an intentional
# exception to the project-wide `# typed: true` convention. See CLAUDE.md.

class App
  hash_branch("api", "task-lists") do |r|
    require_auth

    # GET /api/task-lists - List all task lists for a workspace
    r.is do
      r.get do
        workspace_id = r.params["workspace_id"]

        unless workspace_id && member_of_workspace?(workspace_id)
          response.status = 403
          next { error: "Access denied" }
        end

        task_lists = TaskList.for_workspace(workspace_id)
        pool = PoolSerializer.new(membership: current_membership)
        pool.add(:task_list, task_lists)

        response.status = 200
        { objects: pool.to_a }
      end

      # POST /api/task-lists - Create a new task list
      r.post do
        workspace_id = r.params["workspace_id"]

        unless workspace_id && member_of_workspace?(workspace_id)
          response.status = 403
          next { error: "Access denied" }
        end

        result = TaskLists::Create.call(
          workspace_id: workspace_id,
          membership: current_membership,
          name: r.params["name"]&.strip,
          id: r.params["id"]
        )
        handle_result(result, success_status: 201)
      end
    end

    # /api/task-lists/:id routes
    r.on String do |id|
      find_result = TaskList.find_result(id)
      unless find_result.success?
        error = find_result.failure
        response.status = error.http_status
        next error.to_api_hash
      end
      task_list = find_result.value!

      response.status = 403
      next { error: "Access denied" } unless member_of_workspace?(task_list.workspace_id)

      # PUT /api/task-lists/:id - Update a task list (rename and/or reposition)
      r.is do
        r.put do
          position_param = r.params["position"]
          position = position_param ? position_param.to_f : nil
          result = TaskLists::Update.call(
            task_list_id: task_list.id,
            name: r.params["name"]&.strip,
            position: position,
            membership: current_membership
          )
          handle_result(result)
        end

        # DELETE /api/task-lists/:id - Delete a task list
        r.delete do
          result = TaskLists::Delete.call(task_list_id: task_list.id, membership: current_membership)
          handle_result(result)
        end
      end

      # POST /api/task-lists/:id/items - Add an item
      r.on "items" do
        r.is do
          r.post do
            result = TaskLists::AddItem.call(
              task_list_id: task_list.id,
              membership: current_membership,
              content: r.params["content"]&.strip,
              id: r.params["id"],
              assignee_user_id: r.params["assignee_user_id"]
            )
            handle_result(result, success_status: 201)
          end
        end

        # /api/task-lists/:id/items/:item_id routes
        r.on String do |item_id|
          # The member's own reminder on the item ("Remind me"). Before the
          # item's routes, whose verbs match any remaining path.
          r.is "alert" do
            # PUT /api/task-lists/:id/items/:item_id/alert - Set it, or change its trigger
            r.put do
              result = TaskAlerts::Set.call(
                task_list_id: task_list.id,
                task_item_id: item_id,
                membership: current_membership,
                id: r.params["id"],
                trigger: r.params["trigger"]
              )
              handle_result(result)
            end

            # DELETE /api/task-lists/:id/items/:item_id/alert - Remove it
            r.delete do
              result = TaskAlerts::Remove.call(
                task_list_id: task_list.id,
                task_item_id: item_id,
                membership: current_membership
              )
              handle_result(result)
            end
          end

          # PUT /api/task-lists/:id/items/:item_id - Update an item (content, completion, position, list, due date, assignee, repeat and/or note)
          r.put do
            completed_param = r.params["completed"]
            completed = completed_param == true || completed_param == "true" ? true : (completed_param == false || completed_param == "false" ? false : nil)

            position_param = r.params["position"]
            position = position_param ? position_param.to_f : nil

            # Tri-state: absent leaves the due date alone; null removes it
            due =
              if r.params.key?("due")
                r.params["due"]
              else
                :unset
              end

            # Tri-state, like the due date
            assignee_user_id =
              if r.params.key?("assignee_user_id")
                r.params["assignee_user_id"]
              else
                :unset
              end

            # Tri-state too: null stops the task repeating
            recurrence_rules =
              if r.params.key?("recurrence_rules")
                r.params["recurrence_rules"]
              else
                :unset
              end

            # Tri-state: left out leaves the note, null or blank removes it
            description =
              if r.params.key?("description")
                r.params["description"]
              else
                :unset
              end

            result = TaskLists::UpdateItem.call(
              task_list_id: task_list.id,
              task_item_id: item_id,
              membership: current_membership,
              content: r.params["content"]&.strip,
              completed: completed,
              position: position,
              new_task_list_id: r.params["task_list_id"],
              due: due,
              show_without_time: r.params["show_without_time"] == true,
              assignee_user_id: assignee_user_id,
              recurrence_rules: recurrence_rules,
              repeat_from: r.params["repeat_from"] || "due",
              next_id: r.params["next_id"],
              description: description
            )
            handle_result(result)
          end

          # DELETE /api/task-lists/:id/items/:item_id - Delete an item
          r.delete do
            result = TaskLists::DeleteItem.call(
              task_list_id: task_list.id,
              task_item_id: item_id,
              membership: current_membership
            )
            handle_result(result)
          end
        end
      end

      # POST /api/task-lists/:id/clear-completed - Delete the completed items
      # whose ids are given; all of them when none are (older clients)
      r.on "clear-completed" do
        r.post do
          ids = r.params["ids"]
          ids = nil unless ids.is_a?(Array)
          result = TaskLists::ClearCompleted.call(task_list_id: task_list.id, membership: current_membership, ids: ids)
          handle_result(result)
        end
      end
    end
  end
end
