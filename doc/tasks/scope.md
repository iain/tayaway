# Tasks: scope

Status: everything under In is built (2026-12-21). Next is a view across all of a user's workspaces, planned in [across-workspaces.md](../workspaces/across-workspaces.md). Lines marked (Decided.) are settled. Read [Before you build](#before-you-build) before building something from Later; the rest says what we built and why.

Sync Engine v2 aimed for completeness. This effort aims for the smallest set that makes Tayaway a good shared task list for couples and small groups. The retirement of Microsoft To Do on 2027-06-30 is the occasion, not the audience: we don't build a migration path. Evidence for each line is in [prior-art.md](prior-art.md).

## Goal

> A couple can switch from To Do, and nothing they use every week is missing.

## The filter

An item is **in** only if it passes all three:

1. **Would they leave over it?** Missing it on day one sends them back to the alternatives.
2. **Does it serve sharing?** Our edge is the partner and small-group case, not solo productivity.
3. **Is it cheap given what we have?** Workspaces, sync, offline, push reminders and the calendar already exist.

One exception: anything **cheap to decide now and expensive to change later** gets designed now, even if it's built later.

## In

All built.

| Item                                                                                                                             | Why                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Tasks-only workspace and a tasks home                                                                                            | Otherwise a tasks-only workspace opens on an event dashboard                                |
| Due date (optional time) and one reminder                                                                                        | Every To Do view hangs off the date; reminders reuse the chore-roster push plumbing         |
| Repeat: daily, weekly on chosen days, monthly, yearly, every N; from the due date or from completion; missed occurrences skipped | Used weekly; "from completion" is To Do's most requested missing feature and costs one flag |
| One optional assignee, "Assigned to me", who completed it                                                                        | The reason couples share a list; "who completed it" is a known To Do gap                    |
| Notes on a task                                                                                                                  | Used constantly                                                                             |
| Planned view: overdue, today, upcoming                                                                                           | To Do's main view of anything with a date                                                   |

## Keep as it is

- **Completed items stay visible for an hour, then move to a collapsed History section.** A ticked-off item sinks to the bottom so a shopper can still see what they already grabbed (`frontend/src/components/tasks/groupTaskItems.ts`); after an hour it moves to History, closed by default. Plus "Clear completed". New task features must not break this; long-lived lists stay tidy because of it.

## Later: keep possible, don't build

- Steps (a checklist in a task)
- Important / star (cheap as a shared flag; a personal flag needs per-user state)
- Dated tasks on the calendar: on Tayaway's own calendar, or a subscribable iCalendar feed per workspace for Google, Apple or Outlook calendars
- My Day and other personal state on shared tasks (per-user rows, the same way as reminders below)
- A personal workspace for every user by default: Tayaway's answer to private lists
- Planned and "Assigned to me" across all of a user's workspaces: under way, see [across-workspaces.md](../workspaces/across-workspaces.md). Not free: the client follows only its user scope and the open workspace (`followedScopes()` in `frontend/src/stores/websocket.ts`), so this needs either following every workspace at once or copying what the view needs into the user scope
- Moving a list to another workspace, which is how "share this list" would look for us (the list changes scope; its assignees may not be members there)
- Taking turns on a repeating task
- Typing dates in plain language, including Dutch
- List groups, comments, Someday, separate start date and deadline, attachments
- Importing a file, if Microsoft's promised export turns out to be usable (no Microsoft sign-in needed)

## Never

Written down so we don't drift into them:

- Points, leaderboards, rewards
- Roles and permissions inside a workspace
- Private lists inside a shared workspace, the Apple Reminders way: the workspace is what you share in Tayaway, and a per-list audience would bring per-list permissions in through the back door. A private list goes in a personal workspace
- Time tracking, boards, habits
- Full iCalendar or JSCalendar support: CalDAV, JMAP, two-way VTODO sync, or every repeat shape in the interface
- Signing in with Microsoft to import (needs a developer account and app registration; not worth it for us)
- Two-way sync with To Do

## Decide now, build later

- **Tasks follow JSCalendar's `Task`** ([RFC 8984](https://www.rfc-editor.org/rfc/rfc8984.html)), the JSON successor to iCalendar's VTODO. We model after it and build only what's under In. (Decided.)
  - Field names and meanings come from the standard: `due`, `start` (later), `showWithoutTime` for all-day, `timeZone` (the workspace's).
  - `due` is a LocalDateTime (`2027-01-15T09:30:00`), stored as `timestamp without time zone` and read in the workspace's time zone, which isn't copied onto each task: a household that moves keeps its 9:00 at 9:00. A due date shown without a time is stored at midnight, so each day has one spelling. "Today" and overdue are the workspace's, not the phone's. (Decided and built, 2026-12-20.)
  - The repeat rule is a JSCalendar `RecurrenceRule` object in a JSON column, not an RRULE string: both frontend and backend read its fields directly, with no parser. The fields mirror RRULE one-to-one, so RRULE and VTODO are produced only at the edges (a calendar feed, an export).
  - The interface offers only the shapes under In; the server validates the rule against that subset, so wider shapes can come later without reshaping tasks.
  - A task repeats from its `start` if set, otherwise from its `due`, as the standard says. A repeat needs a due date; removing the due date stops it.
  - A rule from the due date names its own day (`byDay`, `byMonthDay`, `byMonth`), so the next occurrence follows from the rule and the task just done. Moving one occurrence's date in the Schedule dialog takes the series with it, as in To Do and Apple Reminders: the dialog then reads "Weekly on Wednesday", so the change shows before it's saved. A month day the month lacks falls back to its last day (`skip: backward`): monthly on the 31st is 28 February, then 31 March, and the 28 February occurrence still reads "Monthly on the 31st". (Decided and built, 2026-12-20.)
  - Two things the standard lacks are ours: a `repeatFrom` flag (due date or completion; from completion allows only frequency and interval), and how a completed occurrence is recorded.
  - Completing a repeating task completes that row, so it sinks and goes to History like any other task and keeps who completed it. The server creates the next occurrence as a new row with an ID the client supplied (SYNC-G-203); the rule, assignee and reminders move to it. The client shows it at once, also offline, from the same rules (both check `backend/spec/fixtures/task_recurrence.json`); the server's copy wins. Undoing the completed one doesn't take the next one back, and a done task can't be given a repeat. (Decided and built, 2026-12-20.)
  - Missed occurrences are skipped: the next due date is the first one after the old one that isn't before today in the workspace's time zone. From completion, it's the interval after the day it was done. Either keeps the time of day.
  - The Schedule dialog (“Schedule…” in a task’s menu) offers Daily, Weekdays, and weekly, monthly or yearly on the due date's day; Custom… sets every N days, weeks (on chosen days), months or years, and whether to count from the due date or completion.
  - Watch [JSCalendar 2.0](https://datatracker.ietf.org/doc/draft-ietf-calext-jscalendarbis/), close to final in December 2026, for changes to recurrence.
- **A reminder belongs to the person who set it**, as in To Do: setting one on a shared task doesn't ping the partner. (Decided and built, 2026-12-20.)
  - Reminders are their own entity, `task_alerts (id, user_id, task_item_id, workspace_id, trigger…)`, after JSCalendar's `Alert`, which JMAP Calendars makes per-user. Code and data use the standard's name (`TaskAlert`, `taskAlert`, `trigger`, later `acknowledged`); people see "Remind me", the word To Do and Apple use. This doc says reminder because it describes what people see.
  - They sync in the user's own scope (`user:<id>`, `audience: :user` in `ObjectRegistry`), the way notifications do; the sync engine needs no changes. Per-object permissions can't do this: they govern what a member may do with an object, not whether they receive it, and every member following a workspace scope receives every row in it.
  - The trigger is an offset from the task's `due`, not an absolute time, so it carries over to each occurrence of a repeating task and follows a due date a partner moves. A reminder points at the repeating task, not one occurrence.
  - `trigger` is stored as the standard's object, `{"@type": "OffsetTrigger", "offset": "-PT15M", "relativeTo": "end"}` (`end` is a task's `due`), one per person and task. A task needs a due date to have one, so "Remind me" sits in the Schedule dialog; removing the due date removes everyone's reminders on the task, as there's nothing left to count from.
  - Weeks and days in the offset are calendar days and hours are exact, as the standard says, except on a due date without a time: that is a day, not a moment, so its offset is read on the wall clock and "on the day, 09:00" stays 09:00 on the day the clocks change.
  - "Remind me" offers at the due time, 15 minutes, an hour or a day before; without a time, 09:00 on the day or the day before. The server accepts any offset up to 28 days either way. Under the choice, the dialog says when it goes off, or that it won't when that moment has passed; the frontend reckons it by the server's rule, checked against the same cases.
  - Deleting a task cascades to its reminders; leaving a workspace deletes that person's reminders there: their key points at the membership, so the database does it, whatever removes the member.
  - The server sends the push from a job queued for the moment (`TaskAlerts::Schedule`), requeued when the due date, the workspace's zone or the reminder changes. The job reads everything again and sends nothing if its moment is no longer current, like `ChoreRosters::SendReminder`; a moment still ahead (new zone rules can move it) is queued again. Nothing is sent while the workspace has tasks switched off. The push opens that workspace's lists, whichever workspace the app last had open.
  - My Day, a personal star and snooze (JSCalendar's `acknowledged`) later use the same per-user pattern.

- **A task has at most one assignee, a member of its workspace** (Decided and built, 2026-12-20.)
  - JSCalendar has no single assignee: its `participants` map, with roles and a `progress` each, says far more than a household needs. Tasks get `assignee_user_id` and `completed_by_user_id` (`assigneeUserId`, `completedByUserId`); a calendar feed or export can turn them into participants at the edge.
  - A member who leaves a workspace drops off its tasks (a trigger on `workspace_memberships`, whatever removes them). Who completed a task stays: it's history.
  - "Assigned to me" is a filter on the Tasks page (`?assigned=me`), within the open workspace. Lists stay visible while it's on, and what you add then is yours.
  - Assigning someone doesn't notify them yet. To Do pushes "assigned to you"; that's a candidate for later.
  - A reminder stays with the person who set it, also on a task assigned to someone else: reminders are personal, and "remind my partner" would be its own feature.

- **A task opens into one task sheet, and Planned is a second view of the same rows.** The sheet holds the note (JSCalendar's `description`), schedule, repeat and assignee, replacing the Schedule and Assign dialogs; it's a URL (`?task=<id>`), a side panel on desktop and a full page on a phone. Planned is a "Lists | Planned" toggle on the Tasks page (`?view=planned`), grouped Overdue, Today, Tomorrow, Next 7 days, Later; Tasks always opens on Lists. Details in [task-sheet-and-planned.md](task-sheet-and-planned.md). (Decided 2026-12-20, built 2026-12-21.)

- **A workspace lists the areas it uses**, `features` on `workspaces`: `events` and `tasks` today, at least one on. Expenses and chores belong to events, so there's no separate switch for them. Switching an area off hides its pages and deletes nothing; it's a preference, not a permission, so the server doesn't refuse event routes. A workspace without events opens on its lists. (Decided and built, 2026-12-18.)

## Before you build

**How we got here:** [prior-art.md](prior-art.md) has the evidence: To Do itself, the apps people are moving to, household apps, open source, and what users said when the shutdown was announced. Its last section lists the questions it raised; this doc answers them.

**Still open:** nothing at the moment. Add a question here when one comes up, to settle before building the item it affects.

**Where things are today:**

| What                     | Where                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| Task models and services | `TaskList`, `TaskItem` in `backend/app/models/`; `backend/app/services/task_lists/`       |
| Completed-items grouping | `frontend/src/components/tasks/groupTaskItems.ts`, `TaskListCard.vue`                     |
| Push reminder pattern    | `backend/app/services/chore_rosters/schedule_reminder.rb`, `send_reminder.rb`             |
| Workspace time zone      | `Workspace#timezone`                                                                      |
| Adding a synced type     | The checklist in [`doc/sync/backend.md`](../sync/backend.md)                              |
| Changing the API shape   | [`doc/protocol-versioning.md`](../protocol-versioning.md); migrations stay additive       |
| Existing iCalendar code  | `frontend/src/utils/ics.ts`, `backend/app/services/date_polls/on_closed.rb` (VEVENT only) |

**How to build:** Each item under In starts with a failing Playwright test of what the user sees (see `CLAUDE.md`). Scenarios per type of user (a couple, a household, a small group) are the next step of this effort and don't exist yet; until they do, the In table and its reasons are the spec.
