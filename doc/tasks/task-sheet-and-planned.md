# Notes, the task sheet and Planned

The design for the last two items under In in [scope.md](scope.md): notes on a task and the Planned view. Agreed 2026-12-20; built in two PRs, notes and the task sheet first, then Planned.

## Who and what for

Couples and small groups who came from To Do. Mostly quick phone check-ins ("what's due today", ticking things off in a shop), sometimes a longer planning session on a desktop. The visitor is getting things done: scanning, consistency and the real scene of use lead.

- **Lists stay the shared home:** where people add, shop and reorder.
- **Planned answers one question:** what's due, and when, across our lists?
- **A task opens into one place** that holds everything about it: note, schedule, repeat, assignee.
- **What's ours, not To Do's:** a task is shared. Planned shows who a task is assigned to and its list, a note is visible to everyone and updates live, and "Assigned to me" works in both views.

## One task, one place, two ways in

Lists and Planned are two ways in to the same task rows. The **task sheet** is the one place a task opens into.

- **It's a URL** (`?task=<id>` on the Tasks page), not a dialog: `DESIGN.md` prefers dedicated routes to modals. Back closes it, a reload keeps it open, and a reminder's push can open it directly.
- **On desktop** it's a panel on the right. The lists stay visible and usable beside it, with no dimmed backdrop.
- **On a phone** it's a full-screen page with a back button: a half-height sheet fights the on-screen keyboard while typing a note.
- **Top to bottom:** checkbox and title, edited in place; the note, a plain-text box that grows as you type and saves on its own, its links clickable; a Schedule row (date, time, reminder, repeat) that opens the schedule fields inline; an "Assigned to" row with the existing chooser; at the bottom, the list it's in, who added it, who completed it, and Delete.
- **The row** gains one quiet note icon beside its date and assignee, read as "has a note". Tapping the task's text opens the sheet; renaming moves into the sheet.
- **The ⋮ menu** keeps Schedule…, Assign to… and Delete. The first two open the sheet at that row, so the separate Schedule and Assign dialogs go away.
- **The note** is JSCalendar's `description`: plain text, `description` in code and data, "Note" on screen. It syncs like any other field; two people editing it at once get the usual overwrite notice.

## Planned

- **A "Lists | Planned" toggle** at the top of Tasks, beside "Assigned to me", which applies to both. `?view=planned` in the URL; Tasks always opens on Lists.
- **Groups:** Overdue (in the existing overdue red), Today, Tomorrow, Next 7 days, Later, in the workspace's time zone.
- **Rows** are the list rows, with the list's name in place of what the group already says: Today and Tomorrow show the time, Next 7 days the weekday, Later the date. Within a day, tasks without a time come first, then by time, as Apple Reminders does.
- **No drag handles:** the date is the order. **No add box:** adding there would need a "which list?" choice; people add in their lists.
- **Only open tasks with a due date.** A task ticked off strikes through and sinks away after the usual pause; a repeating task's next occurrence appears in its group at once.
- **Empty:** "Nothing planned. Tasks with a due date show up here." With the filter on: "Nothing planned for you."
- **The open workspace only.** Planned across all of a user's workspaces stays under Later in scope.md.

## Edges

- **Sizes:** notes are usually one line or a link, at most the long-text limit. Lists run 1–20 with up to about 200 tasks; Planned 0 to 100+, Overdue possibly long, all shown.
- **A done task:** its note stays editable; Repeat is disabled, as now.
- **Deleted by a partner while open:** the sheet closes with a notice saying who did it.
- **Offline:** every edit queues as it does now.
- **Focus:** opening the sheet puts focus on the title; Escape or Back closes it and returns focus to the row it came from.

## Untouched, and not doing

- **Untouched:** list cards, inline adding, drag to reorder, completed tasks visible for an hour then in History, Clear completed, the keyboard shortcuts, push reminders.
- **Not doing:** formatting or Markdown toolbars, attachments, comments or an activity log (the Never list), settings for Planned's groups, Planned across workspaces, My Day.
