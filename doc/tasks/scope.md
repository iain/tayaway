# Tasks: scope

Status: draft. The goal and the filter are agreed; where each item lands is a proposal until we go through it.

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

| Item                                                                                                                             | Why                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Tasks-only workspace and a tasks home                                                                                            | Otherwise a tasks-only workspace opens on an event dashboard                                |
| Due date (optional time) and one reminder                                                                                        | Every To Do view hangs off the date; reminders reuse the chore-roster push plumbing         |
| Repeat: daily, weekly on chosen days, monthly, yearly, every N; from the due date or from completion; missed occurrences skipped | Used weekly; "from completion" is To Do's most requested missing feature and costs one flag |
| One optional assignee, "Assigned to me", who completed it                                                                        | The reason couples share a list; "who completed it" is a known To Do gap                    |
| Notes on a task                                                                                                                  | Used constantly                                                                             |
| Planned view: overdue, today, upcoming                                                                                           | To Do's main view of anything with a date                                                   |
| Completed tasks hidden by default                                                                                                | Long-lived shared lists fill up with finished items                                         |

## Undecided

| Item                          | Lean                      | Why                                                                                                                                                                                                     |
| ----------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Steps (a checklist in a task) | In, as a simple checklist | To Do users use them heavily                                                                                                                                                                            |
| Important / star              | In, as a shared flag      | Cheap if shared; a personal flag needs per-user state                                                                                                                                                   |
| Dated tasks on the calendar   | In, if small              | The most-upvoted complaint in the shutdown thread. Two forms: on Tayaway's own calendar, or a subscribable iCalendar feed per workspace (events and dated tasks) for Google, Apple or Outlook calendars |

## Later: keep possible, don't build

- My Day and other personal state on shared tasks (needs per-user rows and a sync design)
- Taking turns on a repeating task
- Typing dates in plain language, including Dutch
- List groups, comments, Someday, separate start date and deadline, attachments
- Importing a file, if Microsoft's promised export turns out to be usable (no Microsoft sign-in needed)

## Never

Written down so we don't drift into them:

- Points, leaderboards, rewards
- Roles and permissions inside a workspace
- Time tracking, boards, habits
- Full iCalendar support: CalDAV, two-way VTODO sync, or every RRULE shape in the interface
- Signing in with Microsoft to import (needs a developer account and app registration; not worth it for us)
- Two-way sync with To Do

## Decide now, build later

- **The repeat rule as its own small object, stored as an RRULE subset** (RFC 5545) plus a "from completion" flag, which RRULE lacks. The interface offers only the shapes listed under In. RRULE is well specified, has libraries on both sides, and To Do's own repeat patterns map onto it, so wider shapes or taking turns can come later without reshaping tasks. (Decided.)
- **Where personal state on a shared task lives**, so My Day doesn't force a migration.
