# Tasks: scope

Status: draft. The goal and the filter are agreed; where each item lands is a proposal until we go through it.

Sync Engine v2 aimed for completeness. This effort aims for the smallest set that wins people leaving Microsoft To Do before its apps retire on 2027-06-30. Evidence for each line is in [prior-art.md](prior-art.md).

## Goal

> A couple can move from To Do in one evening, and nothing they use every week is missing.

## The filter

An item is **in** only if it passes all three:

1. **Would they leave over it?** Missing it on day one sends them back to the alternatives.
2. **Does it serve sharing?** Our edge is the partner and small-group case, not solo productivity.
3. **Is it cheap given what we have?** Workspaces, sync, offline, push reminders and the calendar already exist.

One exception: anything **cheap to decide now and expensive to change later** gets designed now, even if it's built later.

## In

| Item                                                                                                                             | Why                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Tasks-only workspace and a tasks home                                                                                            | Otherwise a tasks-only workspace opens on an event dashboard                                |
| Due date (optional time) and one reminder                                                                                        | Every To Do view hangs off the date; reminders reuse the chore-roster push plumbing         |
| Repeat: daily, weekly on chosen days, monthly, yearly, every N; from the due date or from completion; missed occurrences skipped | Used weekly; "from completion" is To Do's most requested missing feature and costs one flag |
| One optional assignee, "Assigned to me", who completed it                                                                        | The reason couples share a list; "who completed it" is a known To Do gap                    |
| Notes on a task                                                                                                                  | Used constantly, and carried by the import                                                  |
| Planned view: overdue, today, upcoming                                                                                           | To Do's main view of anything with a date                                                   |
| Import from To Do, with a report of what was dropped and an "invite your partner" step                                           | The price of entry; only matters before June 2027                                           |
| Completed tasks hidden by default                                                                                                | Imports bring hundreds of old and completed items                                           |

## Undecided

| Item                          | Lean                      | Why                                                      |
| ----------------------------- | ------------------------- | -------------------------------------------------------- |
| Steps (a checklist in a task) | In, as a simple checklist | To Do users use them heavily and the import carries them |
| Important / star              | In, as a shared flag      | Cheap if shared; a personal flag needs per-user state    |
| Dated tasks on the calendar   | In, if small              | The most-upvoted complaint in the shutdown thread        |

## Later: keep possible, don't build

- My Day and other personal state on shared tasks (needs per-user rows and a sync design)
- Taking turns on a repeating task
- Typing dates in plain language, including Dutch
- List groups, comments, Someday, separate start date and deadline, attachments

## Never

Written down so we don't drift into them:

- Points, leaderboards, rewards
- Roles and permissions inside a workspace
- Time tracking, boards, habits
- Full iCalendar repeat rules
- Two-way sync with To Do

## Decide now, build later

- **The repeat rule as its own small object**, so taking turns can be added later without reshaping tasks.
- **Where personal state on a shared task lives**, so My Day doesn't force a migration.
