# Tasks: prior art

Research notes for making Tayaway's task lists a home for people leaving Microsoft To Do, especially couples and small groups who share lists. For each source: what it does best, how it works, and what it suggests for Tayaway. This document is input to a spec, not part of it. Conclusions belong in the spec, and decisions stay open until we make them there.

Claims from secondary sources (reviews, vendor blogs, forum threads, reverse engineering, search-result summaries of pages that could not be fetched) are marked as such. Several sources are competitors describing each other. Check the primary source before depending on a detail. Researched on 2026-12-16.

## Why now

- Microsoft announced on 2026-11-18 that the To Do apps retire on **2027-06-30**, on every platform and for personal as well as work and school accounts. Personal accounts get no replacement and are told to "choose another task-management application". Work and school users are pointed to Planner, but their tasks don't move. ([Microsoft](https://support.microsoft.com/en-us/planner/to-do-to-planner))
- Microsoft promises an export but has published no format or date, and says an export doesn't make the data importable elsewhere. The To Do service and API retire later, on dates not yet announced.
- Todoist (2026-11-21), TickTick (2026-11-20) and Superlist shipped To Do importers within days. One-step import is what people now expect.
- This is the second forced move for many: To Do replaced Wunderlist, which Microsoft bought in 2015 and shut down in 2020.

## The gap in one paragraph

The apps people move to are either simple or shareable, rarely both. Things and Super Productivity have no sharing. Google Tasks has no shared lists. Todoist shares well but is "too complicated for my wife" and costs money for the features To Do gave away. TickTick's free plan shares with one other person. Apple Reminders shares only between iCloud users. The household apps (Cozi, AnyList, Keep) are simple and shared but have weak or no due dates, reminders and assignment. Wunderlist, the app many still mourn, was simple _and_ shared: lists, assignment, comments, almost no setup. Tayaway starts from the shared side (workspaces, real-time sync, offline) and lacks the task basics.

## Contents

- [User voice](#user-voice) (the shutdown thread)
- [The baseline](#the-baseline-what-people-are-losing): Microsoft To Do, Wunderlist, must-haves
- [Where people are moving](#where-people-are-moving): Todoist, TickTick, Things 3, Apple Reminders, Google Tasks, Superlist, Any.do, comparison
- [Household and partner apps](#household-and-partner-apps): Cozi, AnyList, chore apps, Donetick, Google Keep, couples
- [Open-source replacements](#open-source-replacements): Super Productivity, Vikunja, Mindwtr
- [Topics](#topics): repeats, dates and reminders, planning rituals, shared accountability, completed tasks, importing from To Do
- [Cross-cutting themes](#cross-cutting-themes), [Where sources disagree](#where-sources-disagree), [Implications for Tayaway](#implications-for-tayaway)

## User voice

### User voice: the r/microsofttodo shutdown thread

**Best at:** showing why people picked To Do and what they fear losing, in their own words, a month after the announcement.

**What people said:**

- **Why they chose To Do:** "free and had cross-platform mobile apps" was the whole reason one family picked it. Others praise that "sync just worked", the Windows desktop app, and integration with Outlook and Microsoft 365. Several came from Wunderlist and are on their second forced migration ("RIP Wunderlist").
- **Where they are going:** TickTick ("import was pretty smooth", "free version is plenty"), Todoist, Superlist, Apple Reminders (CarPlay, Siri), Google Tasks, Samsung Reminders, and open-source or self-hosted apps: Super Productivity ("free, open source, own your data"), Vikunja (self-hosted), Mindwtr (GTD). Smaller apps (Wintodo, SimplyDo, Cuppalist, tickbase) are advertising in the thread.
- **Complexity vs sharing:** one user moved to Todoist, found it "too complicated for my wife", moved to Google Tasks, and now hates "that I can't share things". The gap between simple and shareable is named outright.
- **Price:** Todoist at about USD 7 a month is called too expensive for people who "don't need most of the advanced features"; one asks for a lifetime licence. The free tier is a deciding factor.
- **Trust:** "Lesson learned: avoid any MSFT app whenever possible"; people expect the next app to be bought and shut down too, and reach for open source and data ownership as insurance. A reply to someone who built their own AI-assisted app lists what a product still offers: "sharing with other non-AI users, multi-device platform, offline access".
- **Tasks with the calendar and email:** a personal subscriber's most-upvoted comment mourns losing tasks with due dates on the same calendar as appointments, and creating a task from an email that links back to it. Todoist's email-in is offered as an answer.
- **Platforms:** Superlist is criticised for having no Windows app (a reply: installing the web app works fine). Samsung Reminders is "unusable on a pc".
- **Import:** importers decide the switch ("Ticktick let me import easily from To Do"). Where there is none, people recreate tasks by hand or rely on CSV. Microsoft's support page says its export "does not mean that the content can be imported into Planner or another application".
- **Related threads (titles only, not read):** "my list has 312 things on it going back to 2021. is it bad to just bin the lot?" (r/productivity, 81 upvotes); "What are you planning to switch to?" (r/productivity, 246 comments); a free exporter tool; Microsoft "telling you to choose another app" (r/sysadmin, 888 upvotes; r/Windows11, 1.1K).

**For Tayaway:** the thread names our position: simple enough for a partner who isn't into productivity tools, shared by default, free, cross-platform (a PWA counts, if it installs well on Windows), and working offline. Tasks with due dates on the calendar next to events is something Tayaway already half has. Import is the price of entry, and a fresh start for stale lists (312 items since 2021) may be as welcome as a faithful copy. Trust is a feature: say plainly how people can get their data out.

**Sources:**

- "Microsoft responds to To Do shutdown as Todoist and Superlist offer easy migration options", r/microsofttodo, about 2026-11-21, read from a saved print copy on 2026-12-16 (forum thread, secondary).
- [Neowin article the thread links](https://www.neowin.net/news/microsoft-responds-to-to-do-shutdown-as-todoist-and-superlist-offer-easy-migration-options/)

## The baseline: what people are losing

### Microsoft To Do

**Best at:** A free, simple, well-synced personal task app with a daily planning ritual (My Day), shared lists with assignment, and Outlook/flagged-email integration.

**How it works:**

- **Task model (Graph API, official):** `todoTask` has `title`, `body` (itemBody, with `bodyLastModifiedDateTime`), `importance` (`low`/`normal`/`high`), `status` (`notStarted`/`inProgress`/`completed`/`waitingOnOthers`/`deferred`), `dueDateTime`, `startDateTime`, `completedDateTime`, `reminderDateTime` + `isReminderOn`, `recurrence` (patternedRecurrence), `categories` (names of Outlook categories), `hasAttachments`, created/modified timestamps. Relationships: `checklistItems` (the "steps"), `attachments` (file attachments), `linkedResources`, extensions. Dates are dateTimeTimeZone (a local time plus a zone name), not bare dates. [Graph todoTask]
- **Steps:** `checklistItem` is flat: `displayName`, `isChecked`, `checkedDateTime`, `createdDateTime`. No nesting, no due date, no assignee. [Graph checklistItem]
- **linkedResource:** `applicationName`, `displayName`, `externalId`, `webUrl`. Back-link to the source (e.g. the flagged email). `webUrl` is optional. [Graph linkedResource]
- **Lists:** `todoTaskList` has `displayName`, `isOwner`, `isShared`, `wellknownListName` (`none`, `defaultList` = "Tasks", `flaggedEmails`). Built-in lists can't be renamed or deleted. The API exposes no list groups, no ordering, no theme/colour. [Graph todoTaskList]
- **Recurrence shape (Graph):** pattern types `daily`, `weekly` (with `daysOfWeek`, `firstDayOfWeek`), `absoluteMonthly` (`dayOfMonth`), `relativeMonthly` (`daysOfWeek` + `index` first..last), `absoluteYearly`, `relativeYearly`; plus `interval` and a range (end date / count / none). The pattern doc is shared with calendar events. [Graph recurrencePattern, patternedRecurrence]
- **Repeat semantics (secondary, forum):** The next occurrence is created only when you complete the current one, and follows the pattern from the original due date, not from the completion date. Example from a user: a 3-month task done about 2 months late got a next due date 1 month out. A daily task completed on day 3 gets a next occurrence due that day. There is no "repeat N days after completion" option in To Do; the Outlook desktop task dialog has "Regenerate new task after each task is completed". Whether steps reset on the new occurrence: I could not verify. [MS Q&A completion thread; search summary]
- **Smart lists (secondary):** My Day resets every night; clearing only removes it from the My Day view, the task stays in its list. A lightbulb shows suggestions (overdue, due today/later, previously added but unfinished, others). A setting auto-adds tasks due today. Important = starred. Planned = incomplete tasks with a due date or reminder, grouped Earlier/Today/Later. Assigned to you = tasks assigned in shared lists or Planner; can be switched off. Smart lists are views: a task created inside one is stored in the default Tasks list. [aggregated guides via search; official page not fetched]
- **Flagged email:** a built-in `flaggedEmails` list. Flagged Outlook mail appears as tasks with a linkedResource back to the message. [Graph todoTaskList]
- **Sharing (official + secondary):** Share, then create an invitation link, send it by any channel. Only people with a Microsoft account can join. Whole lists only, not single tasks. "Limit access to current members" disables the link. "Stop sharing" leaves only the owner. A new link is made if sharing is re-enabled. Assign a task via "Assign to"; the assignee must already have joined. Moving an assigned task to another list resets the assignment. Notification events (secondary): someone joins, task added/completed/unchecked/deleted, task assigned to you; one "Shared list activity" toggle in settings. I could not verify member limits or exact member permissions (my best recollection is that all members can edit everything, unverified). [MS share-a-task-list; MS notifications page appeared in search only; secondary]
- **Platforms (Wikipedia, secondary):** Windows 10+, macOS Ventura+, Android 8+, iOS 17+, web; launched as preview April 2017, sharing added June 2018, redesign September 2019.
- **Not in the data model / no equivalent:** comments on tasks, list groups via API, sub-steps, per-member completion, subtasks with assignees.
- **Love/complaints:** Loved: free, fast, clean, My Day, Outlook integration. Complaints: recurrence always from due date, no comments, no real project features; neglected for years (Windows Central headline, secondary).

**Retirement (official support page, fetched):**

- Announced 2026-11-18 on the Planner blog (secondary report). Apps (web, Windows, Mac, iOS, Android) retire **2027-06-30**, for work/school and personal accounts.
- Work/school: pointed to Planner "My tasks". Existing tasks and lists do not migrate. They stay visible in Planner until 2027-06-30. Shared-list membership, assignments and permissions do not transfer. Planner lacks list groups, printing, email-list capabilities, file attachments on private-plan tasks, Outlook category sync, native desktop apps and offline desktop.
- Personal accounts: Planner is not available; users are told to choose another app.
- Export: Microsoft "will provide a way to export your To Do data" before retirement. Instructions, supported data and limits are unpublished. Export is not migration and may not be importable elsewhere.
- Deletion: "App retirement does not itself schedule existing task data for deletion." The To Do service, APIs and sync retire on separate, unannounced timelines. No deletion date.
- Workarounds mentioned in secondary coverage: an open-source "Microsoft To Do Export" tool on GitHub (not inspected), and classic Outlook Tasks CSV export. Importers (Todoist, TickTick, Superlist) will read through the Graph API, so the fields above are what can be imported; sharing and assignment history is not part of the task fields.

**For Tayaway:** The Graph model is a small, flat target: title, notes, importance, status, due, reminder, recurrence, steps, attachments, link. Mapping it is easy; the hard parts are recurrence (due-date-anchored, with calendar-style patterns) and My Day (a per-user daily view, not a field). Assignment and "Assigned to you" fit a household well, but To Do never had comments or per-person completion, so refugees will not miss those. Avoid copying the quirk that smart lists create tasks in a hidden default list.

**Sources:**

- [Microsoft To Do to Planner (official)](https://support.microsoft.com/en-us/planner/to-do-to-planner)
- [todoTask (official, Microsoft Learn)](https://learn.microsoft.com/en-us/graph/api/resources/todotask?view=graph-rest-1.0)
- [todoTaskList (official)](https://learn.microsoft.com/en-us/graph/api/resources/todotasklist?view=graph-rest-1.0)
- [checklistItem (official)](https://learn.microsoft.com/en-us/graph/api/resources/checklistitem?view=graph-rest-1.0)
- [linkedResource (official)](https://learn.microsoft.com/en-us/graph/api/resources/linkedresource?view=graph-rest-1.0)
- [recurrencePattern (official)](https://learn.microsoft.com/en-us/graph/api/resources/recurrencepattern?view=graph-rest-1.0)
- [patternedRecurrence (official)](https://learn.microsoft.com/en-us/graph/api/resources/patternedrecurrence?view=graph-rest-1.0)
- [Share a task list (official)](https://support.microsoft.com/en-us/todo/share-a-task-list)
- [Recurrence based on completion date (Microsoft Q&A, user forum, 2022)](https://learn.microsoft.com/en-us/answers/questions/4611680/microsoft-todo-recurrence-based-on-completion-date)
- [Microsoft To Do (Wikipedia, secondary)](https://en.wikipedia.org/wiki/Microsoft_To_Do)
- Search-result summaries only (not fetched in full; secondary): [Office Watch retirement](https://office-watch.com/2026/microsoft-to-do-retirement/), [Windows Central](https://www.windowscentral.com/software-apps/microsoft-to-do-survived-years-of-neglect-but-its-now-headed-to-the-microsoft-graveyard), [Get notifications for shared lists (official)](https://support.microsoft.com/en-us/office/get-notifications-for-shared-lists-45a379d7-1d5c-4177-b5b2-b040ca92c27f), [NC Bar guide](https://www.ncbar.org/2020/03/24/task-management-with-microsoft-to-do/)

### Wunderlist

**Best at:** Making shared lists with comments and assignment feel effortless for families and small teams, with almost no setup.

**How it works:**

- **Core model (secondary):** lists, tasks with due date, reminder, subtasks, notes, file attachments, starred tasks, and a separate comment stream per task. Folders grouped lists. Smart lists were generated from due dates, assignments and stars. [search summaries; PCWorld]
- **Collaboration (secondary):** invite people to a list, assign tasks, discuss in per-task comments. This was the main reason families and teams adopted it. The paid tier, Wunderlist Pro (April 2013), added collaboration features such as assignment (per Wikipedia and a 2020 review via search). [Wikipedia; search summary]
- **Calendar and integrations (secondary):** it offered a feed link for due dates importable into Google or iCloud Calendar, plus Zapier and Slack links. [PCWorld 2017]
- **History (Wikipedia):** launched 2010 by Berlin startup 6Wunderkinder; 10M users by December 2014; bought by Microsoft in June 2015 (13M+ users); shutdown announced December 2019 for 2020-05-06, with import into To Do offered.
- **Why people mourn it (secondary):** To Do arrived in 2017 without sharing, comments, assignment, subtasks, folders, smart lists, attachments or calendar feeds. Sharing came June 2018 and steps later. Per the PCWorld 2017 list and later reviews, comments never arrived: To Do only has a single Notes field. Also missing in To Do: auto-reordering of completed steps, hashtags, printing (printing remains absent per the retirement page), watch apps.
- **Successors:** Wunderlist's co-founder's team launched Superlist in early 2024 (Wikipedia). Superlist already ships a To Do importer.

**For Tayaway:** Wunderlist is the closest model to what Tayaway's audience wanted: simple lists, assign, comment, no project-management feel. A comment thread per task is the clearest gap To Do left open. Tayaway has no comment threads anywhere today (only a single comment on a date-poll vote), so this would be new. Wunderlist put sharing behind Pro; free collaboration is a differentiator. I could not verify exact Wunderlist notification behaviour or its limits from fetched pages.

**Sources:**

- [Wunderlist (Wikipedia, secondary)](https://en.wikipedia.org/wiki/Wunderlist)
- [What's wrong with Microsoft To-Do: 8 things lacking in Wunderlist's replacement (PCWorld, 2017-04-24, secondary)](https://www.pcworld.com/article/406501/whats-wrong-with-microsoft-to-do-8-things-lacking-in-wunderlists-replacement.html)
- Search-result summaries only (secondary): [A Tribute to Wunderlist (Cabinet)](https://www.joincabinet.com/resources/a-tribute-to-wunderlist), [Wunderlist history (Taskade)](https://www.taskade.com/blog/wunderlist-history)

### Must-haves for To Do refugees

- **Due date with optional reminder time:** the most basic field; every list view hangs off it.
- **Repeat (daily, weekdays, weekly, monthly, yearly, custom interval):** next occurrence due-date-anchored, created on completion. Offering "from completion" too would beat To Do (users asked for it).
- **Steps (flat checklist) and a notes field on each task:** To Do users use these constantly.
- **Important/star flag:** a built-in view and a quick toggle.
- **Planned view (everything with a date, grouped Earlier/Today/Later):** the main "what's coming" screen.
- **My Day (personal, resets daily, with suggestions):** To Do's signature habit; it is per-user inside a shared list.
- **Assign to a list member and an "Assigned to you" view:** the reason couples and households share lists.
- **Invite link for sharing a list, plus notifications for joins, adds, completions and assignments:** how To Do sharing starts and stays useful.
- **Multiple lists with grouping:** list groups; Planner will not replace them, so this is a visible gap for everyone.
- **File attachments:** To Do has them; Planner private tasks do not.
- **Import from To Do (via export or Graph):** carries title, notes, due, reminder, importance, status, recurrence, steps, links; shared membership and assignments do not come through.
- **Offline use and fast sync on phone and desktop:** retirement page flags no offline desktop in Planner.

## Where people are moving

### Todoist

**Best at:** Fast natural-language capture with the most precise recurrence syntax of the group, plus simple shared projects that work on a free plan.

**How it works:**

- Task model: title, description, date/time, deadline (a separate date in `{curly braces}`), priority p1-p3, labels, project/section, one assignee, reminders, comments. Only tasks with a date appear in Today and Upcoming (search).
- Quick Add parses text: dates in plain language, `#project/section`, `@label`, `p1`, `!14:00` or `!30 min before` for reminders, `+name` to assign (only in shared projects). Words like "monthly" can be mis-parsed as dates; click to make them plain text. (official Quick Add help)
- Repeat semantics (official): `every` computes the next date from the task's scheduled date, not from completion (`every 3 months` set Jan 10 gives Apr 10, Jul 10 even if done late). `every!` computes from the completion day (done Jan 20 gives Apr 20). `after 10 days` becomes `every! 10 days`. `every other fri` starts on the second Friday from now. First occurrence is today by default; `starting`, `ending/until`, `for 3 weeks` bound it.
- Overdue: Today/Upcoming have an Overdue section with a Reschedule button; postponing an overdue recurring task always moves it to tomorrow (search).
- Sharing: invite by name or email; invitees without an account get an email to sign up free. Collaborators have full access: add, assign, complete, comment, upload. All collaborators have equal rights, including removing others. A parent project's share does not cover sub-projects. One assignee per task. Assignees get email or push; an @mention in a comment notifies. No role split in personal shared projects.
- Pricing (official pricing page): Free has 5 personal projects, 5 collaborators per project, 3 filters, automatic reminders only. Pro ($5/mo yearly) has 300 projects and custom/location reminders but the same 5-collaborator cap. Sharing itself is free.
- Importer (official, Nov 2026): copies selected lists one time with read-only access, then disconnects. Skips reminders and files over plan limits. Repeats it can't match become one-time tasks. Shows how many new projects are needed (free cap of 5 projects matters). Re-importing duplicates tasks. Shared lists are copied without inviting anyone. The page doesn't say how notes, steps or due dates map.
- Offline: not verified in my sources.

**For Tayaway:** The `every` / `every!` split is the cleanest vocabulary for "from schedule" vs "from completion" and users already know it. Assignment is single-person and lightweight; that fits a household. The importer copies lists but drops sharing, so To Do users who shared lists with a partner must re-invite them: a gap Tayaway can fill if it imports membership or makes re-invite one step. Todoist's free 5-project cap is a pressure point for people with many To Do lists.

**Sources:**

- [Todoist Microsoft To Do importer](https://www.todoist.com/importer/microsoft-todo) (Todoist, official, 2026)
- [Introduction to recurring dates](https://www.todoist.com/help/articles/introduction-to-recurring-dates-YUYVJJAV) (Todoist help, official)
- [Quick Add](https://www.todoist.com/help/articles/use-task-quick-add-in-todoist-va4Lhpzz) (Todoist help, official)
- [Collaborate with friends or family](https://www.todoist.com/help/articles/collaborate-with-friends-or-family-in-todoist-tzkGUy) (Todoist help, official)
- [Pricing](https://www.todoist.com/pricing) (Todoist, official)
- [Today view help](https://www.todoist.com/help/todoist/get-started/plan-your-day-with-the-today-view-UVUXaiSs) (Todoist help; search snippet only)

### TickTick

**Best at:** The most features per dollar: tasks, calendar, habits and a generous repeat model in one app, with a usable free tier.

**How it works:**

- Free limits (secondary review sites, consistent with each other): 9 lists, 99 tasks per list, 19 checklist items per task, 2 reminders per task, 5 habits, basic calendar. Premium US$49.99/yr: 299 lists, 999 tasks per list, 29 members per shared list, timeline view.
- Sharing: per list. Free allows one other member (2 total); Premium owner raises it to 29, and members can stay free. Members can edit, assign tasks to each other, comment and @mention; roles include edit, comment, read-only. No team plan. Assignment appears not locked behind Premium (reviews; not confirmed in official help).
- Smart lists: Today, Tomorrow, Next 7 Days, Inbox, Assigned to Me (search of help center). Smart date parsing from task text can be turned off (search).
- Repeat: TickTick's own blog says a repeat can be set to "Repeat from completion date" (the "N days/weeks/months" form). Per a third-party GitHub issue reverse-engineering the API: `repeatFrom` 0 = due date, 1 = completion date (same time of day), 2 = calendar, skipping missed occurrences (server default). A repeating task is one row that moves forward; future occurrences can't be completed early. "Skip" moves to the next occurrence. A third-party app modelled on TickTick notes the next date is strictly after the current due date even when overdue. These are not official docs.
- Habits are a separate object from tasks (own limits and stats).
- Import: TickTick announced a Microsoft To Do import on Nov 20, 2026 (web: Profile > Settings > Integrations & Import). What transfers is unclear. One guide claims lists, steps, important-as-priority and reminders map; it gives no repeat mapping and says check repeats and shared lists afterwards (secondary).
- Offline: not verified.

**For Tayaway:** The three repeat anchors (due, completion, calendar-skip) show how much users want control. Free sharing capped at two people covers couples but not small groups, which is a gap Tayaway's workspaces could undercut. TickTick keeps habits as a separate object from tasks, the same split chore apps make (see [the chore apps](#ourhome-sweepy-and-tody-household-chores)).

**Sources:**

- [TickTick: repeat upon completion date](https://blog.ticktick.com/2013/10/29/repeat-your-tasks-upon-completion-date/) (TickTick blog, 2013, official)
- [TickTick date semantics issue](https://github.com/prabhuakshay/nudge/issues/8) (GitHub issue, reverse engineering)
- [Yarukoto PR 168](https://github.com/wyne/yarukoto/pull/168) (GitHub, third-party)
- [TickTick review](https://www.projectmanagement.center/reviews/ticktick-review) (secondary)
- [TickTick pricing 2026](https://vyneron.com/en/blog/ticktick-pricing-2026) (secondary)
- [Moving To Do to TickTick](https://www.usecarly.com/blog/microsoft-to-do-to-ticktick/) (secondary)
- [WinBuzzer on To Do shutdown](https://winbuzzer.com/2026/11/21/microsoft-to-do-app-shutdown-june-2027-xcxwbn/) (news, 2026-11-21)
- [TickTick Add Tasks help](https://help.ticktick.com/articles/7055782422935240704) (official; search snippet only)

### Things 3

**Best at:** A calm, opinionated personal planner whose date model keeps "today" short.

**How it works:**

- Lists (official): Today holds to-dos whose start date, deadline or repeat matches today; calendar events show at the top. This Evening is a section at the bottom of Today. Upcoming holds future-dated to-dos; the next seven days are shown separately, and to-dos move into Today when their start date arrives. Anytime is all active undated to-dos (deadline items stay there). Someday holds ideas, hidden from Anytime and Upcoming; review it every couple of months.
- Start date vs deadline are separate. A deadline is when it must be finished; a start date is when to begin. A "days earlier" setting makes a deadline item appear early.
- Repeats (official): "after completion" or fixed schedule (daily/weekly/monthly/yearly; "Regularly" on iOS). Each repeating item is a template; Today holds copies. Edit the template to change future copies; pause, resume, create next copy by hand. Docs do not explain exact next-date maths or missed repeats.
- Headings, checklists, time reminders, Siri, Mail to Things. Things Cloud sync.
- No sharing. Cultured Code's FAQ, quoted by a competitor's blog (secondary, Sept 2026): no real-time sharing, no assignment, no comments. Workaround is sharing one login. This is why couples and households leave it.
- One-time purchase (secondary, USD): iPhone $9.99, iPad $19.99, Mac $49.99. Apple only; no web.

**For Tayaway:** The start date vs deadline split and the Someday bucket are what users praise; they are a small addition to a plain due date. Template-plus-copies repeats solve "what if I skip it" but are heavier than a single moving row. The sharing gap is exactly Tayaway's niche, but Things users are mostly solo and Apple-only.

**Sources:**

- [In-depth: Today, Upcoming, Anytime, Someday](https://culturedcode.com/things/support/articles/4001304/) (Cultured Code, official)
- [Using repeating to-dos](https://culturedcode.com/things/support/articles/2803564/) (official)
- [Scheduling to-dos](https://culturedcode.com/things/support/articles/2803579/) (official)
- [Things 3 for teams](https://donebear.com/blog/things-3-for-teams) (competitor blog, 2026)
- [Things 3 pricing](https://lifestack.ai/blog/things-3-pricing) (secondary)

### Apple Reminders

**Best at:** Free, built-in, deeply OS-integrated shared lists (Siri, location, notifications) with decent collaboration.

**How it works:**

- Sharing (official): share a list; invitees accept, then add, delete, complete items. You can assign a reminder only after the list is shared; reassign or remove assignment from the assignee chip. Per-list switches for notifying on "Adding Reminders" and "Completing Reminders". Your own reminder alerts are private, not shared.
- iOS 17+ has Early Reminder to alert before an assigned task is due (official).
- Grocery lists (search of Apple support): choose List Type Groceries; items auto-sort into categories like Produce. Apple Intelligence categorisation is a separate option. I could not read the page text itself.
- Cross-platform limits (official): sharing needs both people on upgraded iCloud reminders. Upgraded reminders don't work on old OS versions. Windows and Android only get iCloud.com in a browser; no native app; iCloud reminders don't appear in Outlook. Secondary reviews call the web version limited (no location reminders).
- Location reminders, repeat semantics and offline: not verified from fetched sources.

**For Tayaway:** Opt-in notify-on-add / notify-on-complete per shared list is the right granularity and cheap to copy. Assignment only after sharing is natural. Grocery auto-categories are a strong draw for couples but overlap shopping lists, not tasks. Android and Windows partners are the clearest hole in Apple's offer.

**Sources:**

- [Share and assign reminders](https://support.apple.com/en-us/105124) (Apple, official)
- [Update the Reminders app in iOS 13 or later](https://support.apple.com/en-us/102457) (Apple, official)
- [Make a grocery list](https://support.apple.com/guide/iphone/make-a-grocery-list-iph80ba26e1f/ios) (Apple; page text truncated, details from search)

### Google Tasks

**Best at:** Zero-setup tasks inside Gmail and Calendar.

**How it works:**

- Lists with subtasks, date (with optional time), and Calendar shows dated tasks on the grid, draggable (secondary). Appears in Gmail, Docs and Chat side panels (official).
- Repeat (official): choose day/week/month/year and an end. The page does not say whether the next date is from the due date or completion. Completing a repeat shows the next instance on its scheduled date. Shared tasks and subtasks can't repeat; repeating tasks can't move lists; stopping a series is permanent; no history view.
- No native shared lists. Assignment exists only in Chat spaces and some Docs (Workspace), one assignee (secondary). Users complain; I did not find direct user quotes.
- Offline and NL dates: not verified.

**For Tayaway:** The repeat restrictions show what goes wrong when repeat is bolted on (subtasks, sharing, moving). Specify those interactions up front. Calendar-grid display of dated tasks is the integration to consider, given Tayaway has a calendar.

**Sources:**

- [Manage repeating tasks](https://support.google.com/tasks/answer/12132599?hl=en&co=GENIE.Platform%3DDesktop) (Google, official)
- [Google Tasks intro](https://support.google.com/tasks/answer/7675772) (official)
- [Google Tasks guide](https://2sync.com/blog/google-tasks-complete-guide) (secondary, 2026)

### Superlist

**Best at:** A modern Wunderlist successor with notes and tasks together and generous free sharing.

**How it works:**

- Pricing (official): Free has 5 lists and sharing with up to 5 people, unlimited tasks; Basic $5/person/mo ($59/yr) unlimited lists and guests. Platforms: macOS, iOS, Android, Web. No Windows app.
- To Do integration is two-way sync, not a one-time copy, free (per Superlist help, via secondary summaries). Documented fields: titles, completion, due dates. Steps, notes, reminders, repeats, sharing not documented. Toggling a list off and on duplicates it. Disconnected lists stay but stop syncing. The sync may not outlive To Do.
- Shared lists reportedly support assignment and comments (secondary, sources conflict).

**For Tayaway:** Superlist sells continuity: keep using To Do while you try it. It shows that a "sync" importer is a real option but fragile after June 2027. The 5-people free sharing cap is a comparison point for a group tool.

**Sources:**

- [Superlist pricing](https://www.superlist.com/pricing) (official)
- [Moving To Do to Superlist](https://www.movemytasks.com/migrate-microsoft-to-do-to-superlist/) (secondary, quotes the Superlist help)
- [WinBuzzer](https://winbuzzer.com/2026/11/21/microsoft-to-do-app-shutdown-june-2027-xcxwbn/) (news)

### Any.do

**Best at:** Family-oriented shared lists, grocery list and chores in one paid plan.

**How it works:**

- Official site: Family plan for up to 4 members sharing lists, grocery list and chores, $8.33/mo yearly. Teams boards have owners, due dates, comments. Premium $4.99/mo adds WhatsApp and location reminders. Platforms: iPhone, Android, Mac, Windows, web.
- Secondary (lifestack): recurring tasks are Premium-only; free sharing limits unclear (sources conflict).
- Offline: not confirmed. To Do import: not found.

**For Tayaway:** Any.do puts chores next to tasks for families, the overlap Tayaway faces if household chores become repeating tasks. Paywalling recurrence is a complaint worth avoiding.

**Sources:**

- [Any.do](https://www.any.do/) (official)
- [Any.do pricing](https://lifestack.ai/blog/anydo-pricing) (secondary)

### Comparison

Based on what I verified; "?" means not verified.

| App             | Free sharing                  | Assignment        | Repeat from completion   | NL dates                          | Today view                   | Offline                     | To Do import             |
| --------------- | ----------------------------- | ----------------- | ------------------------ | --------------------------------- | ---------------------------- | --------------------------- | ------------------------ |
| Todoist         | Yes (5 collaborators/project) | Yes, one person   | Yes (`every!`)           | Yes, strong                       | Yes                          | ?                           | Yes (one-time copy)      |
| TickTick        | 1 other member                | Yes               | Yes                      | Yes                               | Yes (smart lists)            | ?                           | Announced; scope unclear |
| Things 3        | No sharing                    | No                | Yes (after completion)   | Partial (deadline/reminder entry) | Yes (+ This Evening)         | ? (local-first, unverified) | ?                        |
| Apple Reminders | Yes (iCloud users)            | Yes               | ?                        | ?                                 | Yes (not verified in detail) | ?                           | ?                        |
| Google Tasks    | No (Chat/Docs only)           | Only in Chat/Docs | Not documented           | ?                                 | No (Calendar panel)          | ?                           | ?                        |
| Superlist       | Yes (5 people)                | Reported          | ?                        | ?                                 | ?                            | ?                           | Yes (two-way sync)       |
| Any.do          | Unclear; Family plan paid     | Yes (per sources) | ? (recurring is Premium) | ?                                 | ?                            | ?                           | ?                        |

## Household and partner apps

### Cozi

**Best at:** One shared family account where calendar, to-dos, shopping, chores and meals sit side by side, with a color per family member.

**How it works:**

- Shared account model. Up to 12 members use one account, and every member can view, add, edit and delete all account data. There is no restricted-access option. ([FAQ](https://www.cozi.com/faq/))
- Per-member color dots. Events show the person's name and color. Events for everyone show "All". Colors are editable in Settings. ([FAQ](https://www.cozi.com/faq/))
- To-do lists are unlimited. A list can be Shared or have an owner, and an owner list is color-coded to that person. Sections are made by typing a word in ALL CAPS (mobile) or "Add Section" (web). ([to-do page](https://www.cozi.com/to-do-lists/), [FAQ](https://www.cozi.com/faq/))
- Per-item assignment is not documented. The FAQ says to "use shared to-do lists to assign chores or tasks to specific people", which in practice means a list per person. I could not find a task-level assignee field.
- Shopping lists are a separate tab, automatically shared with everyone. Cozi's reason: groceries would otherwise bury errands. ([to-do page](https://www.cozi.com/to-do-lists/), [FAQ](https://www.cozi.com/faq/))
- Chores are mobile-only. Each member gets an auto-created list, pinnable to the top of their own app. Chores recur daily or weekly only. ([FAQ](https://www.cozi.com/faq/))
- Reminders belong to calendar appointments, not to-dos, as far as the docs say. Only attendees get them. Free allows one reminder per attendee, Gold up to three. Gold also adds change notifications, which skip the person who made the change. ([FAQ](https://www.cozi.com/faq/))
- Gold costs $39/year per the FAQ; a 2024 review says $29.99 (secondary). One subscription covers the whole account. ([FAQ](https://www.cozi.com/faq/), [review](https://www.developgoodhabits.com/cozi-review/))
- To-dos "sit next to" the calendar. They are for tasks that don't belong on the calendar. No documented link between a task and a date. (to-do page, review)
- Users: 4.8 stars from about 406K ratings. Complaints in visible reviews: hard to undo bulk-added items, members without email still trigger notifications, and one request for per-user views so children aren't overwhelmed by a parent's lists. ([App Store](https://apps.apple.com/us/app/cozi-family-organizer/id407108860), secondary)

**For Tayaway:** Cozi shows that "chores", "to-dos" and "shopping" can be three separate list types in one app, and that couples/families accept that split. Its weak spot is the thing Tayaway wants to add: to-dos have no documented assignee or reminder. Per-member color is cheap and effective for "whose is this". Full-trust access (everyone edits everything) is the norm and drew a "private views" request.

**Sources:**

- [Cozi FAQ](https://www.cozi.com/faq/) (Cozi, official)
- [Cozi to-do lists](https://www.cozi.com/to-do-lists/) (Cozi, official)
- [Cozi App Store listing](https://apps.apple.com/us/app/cozi-family-organizer/id407108860) (Apple/Cozi; user reviews, secondary)
- [Cozi review](https://www.developgoodhabits.com/cozi-review/) (Develop Good Habits, 2024, secondary)

### AnyList

**Best at:** Grocery lists that two people share in real time, with store-section categories that both see.

**How it works:**

- Shared lists show changes "instantly" to everyone on the list. ([anylist.com](https://www.anylist.com/))
- Categories are kept per list, not per user, so everyone sees the same ones. Items remember their last category when re-added. Upgrading to this model rebuilt categories and made some look reordered. ([v5.9 notes](https://help.anylist.com/articles/release-notes-anylist-v5-9/))
- Other features: Siri input, item photos, recipe import, meal-plan calendar that adds ingredients to the list, list folders in Complete. ([anylist.com](https://www.anylist.com/))
- Creating and sharing lists is free. Complete is $9.99/year individual or $14.99/year household. Both people need accounts. Works offline. (secondary: [Listful](https://thelistful.com/blog/best-shopping-list-apps-for-couples), which is itself an app vendor.) I could not verify these prices on AnyList's own site.
- The homepage does not mention reminders or assignment. AnyList is about lists, not about who does what.
- Reviewers recommend it most for couples who also want recipes. (Listful, secondary.) I found no independent user complaints.

**For Tayaway:** AnyList is the model for a list that is useful by being shared, with no ownership. Its category behavior is a useful warning: sharing a presentation setting (categories) per list rather than per user avoids two people seeing different layouts. A groceries-style list is a different shape from a task list (no due dates, items re-added often). Tayaway may want to say whether grocery lists are in scope or are just tasks.

**Sources:**

- [AnyList](https://www.anylist.com/) (AnyList, official)
- [AnyList v5.9 release notes](https://help.anylist.com/articles/release-notes-anylist-v5-9/) (AnyList, official)
- [Best shopping list apps for couples](https://thelistful.com/blog/best-shopping-list-apps-for-couples) (Listful, vendor, secondary)

### OurHome, Sweepy and Tody (household chores)

**Best at:** OurHome: points and rewards for kids. Sweepy: a daily per-person cleaning list generated from rooms. Tody: cleaning by how overdue each task is, with no calendar.

**How it works:**

- OurHome: parents assign tasks to members, set recurring (daily/weekly) or one-off tasks, and set points per task. On-time completion earns points, which buy parent-approved rewards. It also has a grocery list and calendar. (secondary: [review roundup](https://www.couponpac.com/top-10/household-chore-apps/ourhome/) via search summary; [Homsy](https://gethomsy.com/blog/comparisons/homsy-vs-ourhome), a competitor.) Homsy reports OurHome could not be installed as of 2026-09-24 and its server had no address. Treat OurHome as possibly dead; I did not verify this independently.
- Sweepy: you add rooms and tasks and a frequency for each. It tracks room cleanliness, ranks tasks by urgency, and builds each person's daily list. Free: custom rooms/tasks, widgets, vacation mode. Premium: today's list, unlimited household members, rotation, per-person eligibility. Private rooms go to their owner and only shared rooms get split. ([Sweepy](https://sweepy.com/how-sweepy-works/)) Leaderboard and coins exist; the leaderboard can now be turned off. (search summary, secondary)
- Sweepy's rescheduling after late or early completion is not documented on the page I fetched. Sweepy prices $3.99/month or $19.99/year (US, Dec 2026, from a competitor's page). ([adhdcleaning.app](https://adhdcleaning.app/blog/sweepy-vs-tody), secondary)
- Tody: each task has an indicator that fills as it gets dirtier. You do what is closest to due. Modes: Relaxed, Standard, Proactive. Seasonal tasks can be paused. Partner or second device needs Premium (Duo $24.99, Family $39.99). A FairShare feature helps a household agree on a split. (adhdcleaning.app, secondary.) How the indicator is calculated is not stated.
- One-off tasks versus chores: I found no source where Sweepy or Tody treat one-off tasks as a core concept. They are routine-only. OurHome mixes both.
- Criticism: FairChore (a competitor, so biased) says leaderboards reward the most diligent person and don't show what each person owes. ([FairChore](https://www.fairchore.com/en/best-chore-apps))

**For Tayaway:** These apps sit on the other side of the line from a task list. A chore is a repeating responsibility whose "due" depends on the last time it was done; a task is a one-time item. Tayaway's chore rosters don't cover this: a roster belongs to one event and fills a closed date range with daily slots for the attendees. A household chore has no end date and no attendance, so it is either a repeating task (likely repeating from completion, perhaps taking turns) or a new object. Points and leaderboards are the part to leave out. Paid sharing (Sweepy, Tody) is a recurring complaint theme to avoid for the couple use case.

**Sources:**

- [How Sweepy works](https://sweepy.com/how-sweepy-works/) (Sweepy, official)
- [Sweepy vs Tody](https://adhdcleaning.app/blog/sweepy-vs-tody) (competitor developer, Dec 2026, secondary)
- [Chore apps compared](https://www.fairchore.com/en/best-chore-apps) (FairChore, competitor, secondary)
- [OurHome vs Homsy](https://gethomsy.com/blog/comparisons/homsy-vs-ourhome) (Homsy, competitor, 2026, secondary)

### Donetick

**Best at:** Self-hosted (AGPL-3.0, Go, about 2.8k GitHub stars) household chores with several explicit rules for who gets the next turn.

**How it works:** (All primary-source claims are from the code at the default branch, read 2026-12-16: `internal/chore/model/model.go`, `scheduler.go`, `handler.go`, `rotation.go`, `repo/repository.go`, `repo/rotation.go` in https://github.com/donetick/donetick. The docs site is thin on semantics, so I did not rely on it.)

- **One object for everything.** A `Chore` has name, description, `frequencyType`, `frequency`, `frequencyMetadata` (days, months, unit, time, timezone, week-of-month pattern, schedule bounds), `nextDueDate`, `isRolling`, `assignedTo`, `assignees[]`, `assignStrategy`, `assignmentRotation`, priority, points, subtasks, labels, project/board section, `requireApproval`, `isPrivate`, `completionWindow`, status, notification settings. A one-off task is a chore with type `once` or `no_repeat`. `always` and `trigger` (created by a "Thing" state change) also never schedule themselves. After completion a `once` chore gets no next date and is archived.
- **Frequency types.** daily, weekly, monthly, yearly, interval (N hours/days/weeks/months/years), days_of_the_week (with every-week, nth-of-month or nth-of-quarter patterns), day_of_the_month (chosen months), adaptive (next gap is a decaying average of recent completion gaps).
- **Next due date.** Per-chore flag `isRolling`. Non-rolling: base is the stored `nextDueDate`, plus one step, regardless of when it was completed. Rolling: base is the completion time. Early completion of a non-rolling chore therefore just moves to the next slot. Late completion by more than one cycle yields a next date still in the past; this is an open bug (issue #834, reproduced on v0.1.79, and the code I read still has the same base-date logic). Missed occurrences are not recorded: a `Missed` history status exists but nothing writes it. Overdue chores stay due, with optional "nagging" notifications.
- **Who is in the rotation.** The explicit `assignees` list; an empty list means the whole circle. Strategies: `random`, `least_assigned`, `least_completed`, `keep_last_assigned`, `random_except_last_assigned`, `round_robin`, `no_assignee` (anyone can complete).
- **When the turn advances.** On completion (and on approval, if `requireApproval`). The next assignee is computed from the chore's current `assignedTo`, not from who performed it: round robin takes the next person in the stored order after the current assignee. If someone else completes it (admins and managers can complete anything, and can credit another member), the completer gets history and points but the rotation still moves on from the assignee. Least-completed counts history rows by `completedBy`, so a helper's work counts for them.
- **Skip.** Records a Skipped history row and schedules the next date. With no rotation policy it keeps the same assignee (`nextAssignedTo := chore.AssignedTo`), so skipping does not pass the turn. A newer `assignmentRotation` policy (modes: every completion, every N scheduled occurrences, every N completions, per week, per month) can count skipped slots and hand over anyway.
- **Member leaves.** In the circle handler, a leaving user is removed from assignees. If the chore's assignee was the leaver, a random remaining assignee is chosen. With no assignees left it falls back to the creator. Chores they created stay.
- **Sharing.** A "circle" is the household. Roles are admin, manager and member. Chores can be private to their creator, and projects can be shared with selected members. Points accrue per user per circle. History keeps assignee, completer, due date, notes, duration and points. Undo of the last action is supported.
- **Notifications.** Per chore: due date, pre-due, overdue nagging, completion, and a circle group channel. Delivery by Telegram, Pushover, webhooks and others, not only push.
- **Reception.** Issue #529: a Thing-triggered chore did not rotate between two kids. Issue #834: past-dated next due date. I did not find reviews to quote.

**For Tayaway:** Donetick shows that one object can cover one-off and repeating tasks, with "once" as a frequency. Its turn-taking is a per-chore assignee list plus a strategy, which is simpler than a roster, but the sharp edges are visible: advancing from the assignee instead of the performer, skip not passing the turn, and late completion producing past due dates. A "take turns" rule would need explicit answers to each. It also shows how quickly the model grows (points, approval, adaptive, bounds) once chores and tasks are merged.

**Sources:**

- [donetick/donetick source](https://github.com/donetick/donetick) (project code, read from a shallow clone, default branch, 2026-12)
- [Issue #834, non-rolling chores schedule a past due date](https://github.com/donetick/donetick/issues/834) (user bug report with reproduction)
- [Issue #529, triggered task does not honor round robin](https://github.com/donetick/donetick/issues/529) (user bug report)

### Google Keep shared checklists

**Best at:** Zero-friction shared lists for people who already have Google accounts.

**How it works:**

- Share a note via the menu, "Collaborator", then add the partner's Google account. Both must have Google accounts. (secondary: [CyberGuy](https://cyberguy.com/daily-tech-tip/share-grocery-list/) and others from search; I could not fetch Google's own help page, the URL I tried returned 404.)
- Changes appear in real time. A user said her husband's added item appeared while she was in the store. (search summary, secondary)
- Works across iPhone and Android. Free. Supports color, labels, images, pinning and a home-screen widget.
- Limits: no categories, no recipes. Any collaborator can add other collaborators. Anyone in a shared Google family group can edit or delete a note shared with the group. (search summary, secondary)
- RemindHer (a vendor) says a plain shared list "creates awareness" but not accountability. ([RemindHer](https://remindher.app/best-task-sharing-apps-couples/))
- I could not verify Keep's per-item assignment or due dates; I believe it has neither, but did not confirm.

**For Tayaway:** Keep wins on setup speed. The two-person case needs only "invite and see the same list". That is the bar Tayaway's task list must beat for a casual couple: no required fields, no setup beyond the invite. Keep's weakness (no owner, no date) is where a simple task list can add value without becoming a project manager.

**Sources:**

- [How to share a grocery list](https://cyberguy.com/daily-tech-tip/share-grocery-list/) (CyberGuy, secondary)
- [Google Keep grocery list](https://www.wellstockd.com/blog/google-keep-grocery-list) (Wellstockd, vendor, secondary; seen in search results only)
- [Best shared to-do apps for couples](https://remindher.app/best-task-sharing-apps-couples/) (RemindHer, vendor, secondary)

### Shared lists in Todoist and Apple Reminders, and what couples need

**Best at:** Todoist: assignment in a shared project with a free tier that fits two people. Apple Reminders: free shared lists with assignment inside the Apple ecosystem.

**How it works:**

- Todoist: assigned people get an email or push notification. One assignee per task. For chores both do, split into sub-tasks or duplicate. Invitees always get Can Edit. Free plan allows 5 people per personal project and 5 personal projects. Features depend on each person's plan. (search result summary of [Todoist help](https://www.todoist.com/help/articles/collaborate-with-friends-or-family-in-todoist-tzkGUy); I could not open the article body.)
- Apple Reminders: assignment only works in shared lists. You can assign to anyone on the list, including yourself. The assignee is notified, and can mute this. Assigned items show in an "Assigned to Me" smart list. Typing @ and a name assigns. Your own reminder alerts are not shared with others. Shared-list alert settings only cover "Adding Reminders" and "Completing Reminders". Everyone needs an Apple Account. Participants can invite others unless the owner turns it off. (search summary of Apple support pages; I could not fetch the article body. [Apple Support](https://support.apple.com/en-ie/105124))
- Fair Play method (Eve Rodsky): whoever holds a task card owns conception, planning and execution, not only the doing. The mental load is the first two. A "minimum standard of care" defines what "done" means. Sharing only execution leaves one partner as permanent project manager. ([Mental Loadless](https://mentalloadless.com/en/blog/fair-play-method-mental-load), vendor; search summaries of other vendors.) Sources conflict on whether a Fair Play app exists; one says no official app.
- Needs stated by vendors (not independent): a named owner on every task; reminders only to the responsible person; recurring templates for repeated chores; adding a task takes under about ten seconds; a shared view that replaces "did you do that?" texts. ([RemindHer](https://remindher.app/best-task-sharing-apps-couples/), [Carry](https://www.carryapp.co/best-shared-to-do-list-apps)). Carry adds: visibility of how long items have been waiting, not only what is ticked off.
- Opposing view: Relia argues forced assignment keeps a manager/helper dynamic and prefers partners claiming tasks from a shared pile (vendor, from search summary). Nagger uses playful notifications.
- Private vs shared: Carry argues a list on one phone is still personal. Cozi reviewers asked for per-user views. No source tested notification fatigue. The RemindHer claims "couples quit within three weeks" and survey figures are unsupported.

**For Tayaway:** The strongest consistent signal is one assignee per task, with the notification going only to that person and mutable. Todoist and Reminders already do this, so assignment is table stakes for refugees, not a differentiator. Open questions for the spec: "claim" versus "assign", whether unassigned means "everyone", and whether a personal view ("assigned to me") is enough instead of private lists. Most of the evidence here is vendor marketing; independent research on what couples want is thin.

**Sources:**

- [Collaborate with friends or family in Todoist](https://www.todoist.com/help/articles/collaborate-with-friends-or-family-in-todoist-tzkGUy) (Todoist, official; seen in search only)
- [Share and assign reminders on iPhone](https://support.apple.com/en-ie/105124) (Apple, official; seen in search only)
- [Fair Play method and the mental load](https://mentalloadless.com/en/blog/fair-play-method-mental-load) (Mental Loadless, vendor, secondary)
- [Best shared to-do apps for couples](https://remindher.app/best-task-sharing-apps-couples/) (RemindHer, vendor, secondary)
- [Best shared to-do apps 2026](https://www.carryapp.co/best-shared-to-do-list-apps) (Carry, vendor, secondary)

### Patterns for shared lists

- **Real-time shared view is the baseline.** Keep, AnyList and Cozi all win on "my partner's addition appears while I'm in the store". Setup friction (accounts, invites) is the main early drop-off risk.
- **Separate list types by job.** Cozi splits to-dos, shopping and chores. AnyList is only shopping. Mixing groceries into tasks buries errands.
- **Chores and tasks are different objects.** Chore apps repeat by "time since last done" or rotation and track fairness. Task apps do one-offs. Neither does the other well.
- **One owner per task, notified alone.** Todoist and Reminders assign to a single person and notify only them. Unowned shared lists are described as awareness without accountability (vendor claim).
- **Assignment can feel like managing.** Vendors split between assigning and claiming. The Fair Play view says owning the noticing and planning matters, not just the doing.
- **Per-member color or "assigned to me" views make a shared list personal.** Cozi uses color and owner lists. Cozi users asked for private views. No source covers private tasks inside a shared list well.
- **Paywalls on sharing sour the couple case.** Sweepy and Tody gate household members behind Premium; Cozi gates multiple reminders; AnyList and Todoist keep the core pair free.
- **Reminders are where notification fatigue lives.** Cozi reminders are per attendee and capped by plan; Reminders alerts are not shared. No independent evidence exists on fatigue, so design choices here are untested.

## Open-source replacements

### Super Productivity

**Best at:** Free, local-first, account-free planning for one person, with every feature unlocked and the data in a plain JSON file you own.

**How it works:**

- Data stays on the device unless you sync. Sync options: SuperSync (own service, end-to-end encrypted, self-hostable), Dropbox, WebDAV. No account needed. MIT licence. Platforms: Linux, macOS, Windows, Android, iOS, browser.
- Task fields from `task.model.ts`: `dueDay` (all-day `YYYY-MM-DD`) or `dueWithTime` (Unix ms), mutually exclusive. Separate `deadlineDay`/`deadlineWithTime`. `remindAt`, `priority` (1/2/3), `doneOn`, `wontDoOn` ("won't do" is a third end state), `parentId` (sub-tasks), `projectId`, tags, attachments, time estimate and time spent per day, `repeatCfgId`.
- Repeat config is a separate object, not a property of the task. Fields: `repeatCycle` (daily/weekly/monthly/yearly), `repeatEvery`, per-weekday booleans, `startDate`, `repeatFromCompletionDate`, `waitForCompletion` (next task created only after the current one is done), `skipOverdue` (missed instances are skipped, not created), `repeatUntilDay`, pausing with `resumeOnDay`, and `deletedInstanceDates` (exceptions). The source has no comments explaining `repeatFromCompletionDate` beyond "bases the new start date on the completion date". It creates a new task per instance, not one task that reopens.
- Built-in Microsoft To Do importer (desktop and web only). Carries over lists as projects, open tasks, steps as sub-tasks, notes, categories as tags, due dates, upcoming reminders, and repeats it supports. Loses completed tasks, past reminders, reminders on repeating tasks, attachments, My Day, links, task order.
- No built-in sharing. How-To Geek says shared lists are not built in and suggests Trello or Nextcloud two-way sync. Secondary sources say it is not a one-to-one replacement: flagged-email tasks are lost.
- Why people pick it (How-To Geek, secondary): free, open source, six years of use by the author, data not on a vendor's server, 24K GitHub stars. The project's own comparison page claims no telemetry (vendor claim).
- How-To Geek notes To Do has no export button, and suggests printing lists to PDF and having an LLM convert them. That shows how desperate the workaround is.

**For Tayaway:** The pull is ownership and permanence, not features. Tayaway is the opposite on sharing: it is the thing Super Productivity cannot do. Two ideas worth noting: a repeat rule held as its own object with explicit "from completion" and "skip overdue" flags, and "won't do" as a distinct end state. Its feature breadth (time tracking, boards) is what to avoid for a simple shared list.

**Sources:**

- [Super Productivity README](https://github.com/johannesjo/super-productivity) (project, accessed 2026-12-16)
- [task-repeat-cfg.model.ts](https://raw.githubusercontent.com/johannesjo/super-productivity/master/src/app/features/task-repeat-cfg/task-repeat-cfg.model.ts) (source code)
- [task.model.ts](https://raw.githubusercontent.com/johannesjo/super-productivity/master/src/app/features/tasks/task.model.ts) (source code)
- [Import from Microsoft To Do](https://super-productivity.com/docs/how-to/import-from-microsoft-to-do/) (project docs)
- [How-To Geek: Microsoft is killing To Do](https://www.howtogeek.com/microsoft-is-killing-to-do-this-free-open-source-app-is-the-forever-home-your-tasks-deserve/) (secondary, review/opinion)
- [Search results summarising the project's comparison page](https://super-productivity.com/compare/microsoft-todo-vs-super-productivity/) (vendor claim; seen only via search snippet)

### Vikunja

**Best at:** Self-hosted, API-first task manager with real sharing (users, teams, link shares) and three explicit repeat modes.

**How it works:**

- Task model (from `tasks.go`): title, description, done/`DoneAt`, due date, start date, end date, priority, `RepeatAfter` (seconds) plus `RepeatMode`, reminders, assignees, relations (subtask, parent, blocking, related). Tasks live in projects. Views per project: List, Kanban, Table, Gantt. Saved filters give cross-project views. Quick Add Magic parses text such as "Buy groceries tomorrow !3".
- Repeat semantics, one task that reopens, not new tasks. When done, it moves due/start/end and reminders forward, resets description checklist items, and clears done.
  - Default mode: interval counted from the task's own dates. Code advances by whole intervals until strictly after now. If the date is already in the future, it adds exactly one interval. So a task finished late skips missed occurrences.
  - Monthly: same day each month, interval ignored, clamped to month end.
  - From current date: due date becomes completion time plus interval. Other reminders keep their offsets.
  - Help page: "every 2 weeks on Tuesday" style rules are not supported. Intervals are seconds, so "monthly" via the default mode is not calendar-aware.
- Reminders: absolute, or relative to due/start/end. A relative reminder with no such date never fires. Delivered in-app and by email.
- Sharing: project can be shared with a user, a team, or by link. Permission levels: 0 read, 1 read/write, 2 admin (manage sharing). Teams have their own admin flag. Assignees must already have project access, and assignment auto-subscribes them to notifications. I could not fetch the dedicated sharing page or link-share details (404), so link-share password and expiry behaviour is unverified.
- Microsoft To Do migrator (`microsoft_todo.go`): scopes `tasks.read tasks.read.shared`. Each list becomes a child project under "Migrated from Microsoft Todo". Mapped: title, done and completion date, importance to priority 1/2/3, one reminder, due date (timezone-adjusted), plain-text body only (HTML dropped), recurrence. Recurrence becomes a fixed number of seconds: daily 86,400, weekly 7 days, monthly 30 days, yearly 365 days. Other pattern types and the range are ignored. Not mapped: steps (checklist items), attachments, categories. `IsShared` is read but unused.

**For Tayaway:** Vikunja's three repeat modes are a clean vocabulary for the "from due date or from completion" question, and its "one task that reopens" model is simpler than spawning copies, though it loses history. Its migrator shows the cheap path loses steps and turns "monthly" into 30 days, which is a trap. Roles of read, write, admin on a project are heavier than a household needs. Assignment auto-subscribing the assignee is a useful notification rule.

**Sources:**

- [tasks.go](https://raw.githubusercontent.com/go-vikunja/vikunja/main/pkg/models/tasks.go) (source code)
- [Dates & Reminders](https://vikunja.io/help/dates-and-reminders) (official help)
- [Tasks help](https://vikunja.io/help/tasks) (official help)
- [Help overview](https://vikunja.io/help/) (official help)
- [Permissions](https://vikunja.io/docs/permissions) (official docs)
- [microsoft_todo.go](https://raw.githubusercontent.com/go-vikunja/vikunja/main/pkg/modules/migration/microsoft-todo/microsoft_todo.go) (source code)

### Mindwtr

**Best at:** A free, offline, GTD-structured task app that starts simple and lets you turn on the heavier GTD tools later.

**How it works:**

- GTD concepts the site and README name: Inbox (capture by desktop shortcut, phone widget, share sheet), next actions, Projects, Waiting For (commitments others owe you), Someday/Maybe, a Focus view (today's schedule plus next actions), Calendar, guided weekly review, recurring tasks. The site does not mention contexts. The README's nearest feature is filtering Focus by location or available tools.
- Optional sync via iCloud, Dropbox, shared folder, WebDAV or own server. No account. AGPL-3.0. Windows, macOS, Linux, iPhone, iPad, Android.
- Imports from Todoist, TickTick, OmniFocus and others. Neither page mentions Microsoft To Do import.
- I did not find recurrence semantics, data model, or user complaints. The README is described only through a fetch summary, so treat details as unverified.

**For Tayaway:** It shows the GTD vocabulary that some To Do refugees want: an inbox and a "waiting for" list. A shared household likely needs only a small piece of it (quick capture, today view). "Waiting For" overlaps with assignment in a group (waiting on someone is an item assigned to them). Single-user by design, so no guidance on sharing. Not evidence of what To Do users specifically bring, as I found no source tying it to To Do migrants.

**Sources:**

- [mindwtr.app](https://mindwtr.app) (product site)
- [Mindwtr repository](https://github.com/dongdongbh/Mindwtr) (project README)

## Others considered

A sweep of 19 "best to-do app" and "To Do alternatives" listicles (2023 to 2026; 13 of them written by app vendors) found few apps not covered above. The most-mentioned of the rest are work or personal tools: Notion, Trello, Asana, OmniFocus, and Microsoft Planner, which is Microsoft's destination for work and school accounts only and has no personal-account equivalent. Remember the Milk (Smart Lists, saved searches as lists) and Lovewick (a free couples chore app, one mention) were left out for thin relevance or evidence. Household newcomers named in vendor lists (Houseful, OneHaus, TickOff, RemindHer, Homsy) are unverified vendor claims.

## Topics

### Repeat semantics

**The question:** When a repeating task is completed (early, on time or late), what is the next date, and what happens to the occurrences that were missed?

**What exists:**

- **RFC 5545 (iCalendar), primary.** VTODO may carry one RRULE. DTSTART is required for any recurring component. DUE must match DTSTART's value type and be later than it. COMPLETED must be UTC and is optional. STATUS for to-dos is NEEDS-ACTION, IN-PROCESS, COMPLETED or CANCELLED. The RFC only models a fixed schedule. It has no "repeat from completion" concept. That is an app-level behaviour layered on top.
- RFC time zones: a time with TZID is fixed to that zone. A time with no TZID is "floating" (same wall-clock time wherever you are). RRULE instances that land on a nonexistent date (Feb 30) are ignored and not counted. For DST gaps the RFC text is muddled: one passage says nonexistent local times are ignored, another says they are interpreted as explicit DATE-TIMEs. A repeated time in fall-back refers to the first occurrence. "Without DTSTART/DUE" a to-do "will be associated with each successive calendar date, until it is completed" (3.6.2). An RRULE can have UNTIL or COUNT. UNTIL must match DTSTART's value type (date vs date-time).
- **Todoist (official help).** Two modes. `every` computes the next date from the scheduled date. `every!` computes it from the completion day. Example: `every! 3 months` completed Jan 20 goes to Apr 20. Todoist only schedules into the future. Completing an overdue `every day` task moves it to tomorrow, not to a catch-up pile. `every Monday` jumps to the next Monday. Postpone on an overdue task moves it to tomorrow. End conditions: `ending/until <date>`, `for 3 weeks`, `from X until Y`, `starting <date>`. Editing: changing the date text changes the whole pattern. Picking a date below it changes only the next occurrence, then the pattern resumes. Typing a new date in the task name drops the recurrence. After a manual reschedule, absolute patterns (`every Tue`) snap back to their schedule. Relative patterns (`every 12 days`) count from the new date. The help page says nothing about time zones.
- **Things (official help).** Two types: "After Completion" and "Regularly". Each repeat is a copy spawned from a hidden template that holds the rule, notes, tags and checklist. Editing the template affects future copies. Editing a copy does not. Optional deadline on the repeat day, with "days earlier" to make the copy appear before it. You can pause, resume, stop, or complete early. The official page does not state how overdue repeats behave. A secondary source (a training course) says unfinished daily "Regularly" items pile up as separate copies, while "After Completion" cannot pile up. Things' API docs say `when` and `deadline` cannot be updated on repeating to-dos.
- **Microsoft To Do (secondary: Microsoft Q&A threads).** Next date follows the original due date, not completion. A task due Jan 1 and completed Feb 1 gets its next date counted from the due date. A daily task completed late re-appears still overdue and users must complete it once per missed day. No "repeat from completion" setting (a frequent request). Planner documents the same behaviour.
- **TickTick (official help; secondary reverse engineering).** Custom repeat has "By Due Dates", "By Completion Date" and "By Specific Dates". A third-party GitHub issue says its data model has three repeatFrom modes: due date, completion date, and calendar (skips missed occurrences, server default). Unverified against official docs. The same source says a repeating task is one row that moves forward, and future occurrences cannot be completed early.
- **Apple Reminders (secondary: Apple Community).** Repeat follows the reminder's own date. No "after completion" option. Users ask for it and use a workaround: change the due date to today before completing.

**Two designs.** "Rolling single row" (Todoist, TickTick, To Do, Reminders): one task whose date moves. "Template plus copies" (Things): history of copies, a place to edit the rule, but more concepts.

**For Tayaway:** Tayaway's chore rosters are event-bound (a closed date range of daily slots), so household repeats are new ground for tasks. The main semantic choices are: (1) from due date or from completion (Todoist and TickTick offer both; To Do and Reminders only the first, and users complain); (2) skip missed occurrences (Todoist) vs pile up (Things "Regularly", To Do). Skipping is the simpler default for shared lists. (3) Store due as a date for all-day and as date plus IANA zone for timed, and decide whether a household shares one zone. Full RRULE is not needed; a small subset would do, with RRULE as an export format.

**Sources:**

- [RFC 5545](https://www.rfc-editor.org/rfc/rfc5545.txt) (IETF, 2009; primary; fetched in parts, sections 3.3.10, 3.6.2, 3.8.x)
- [Todoist: Introduction to recurring dates](https://www.todoist.com/help/articles/introduction-to-recurring-dates-YUYVJJAV) (Todoist help)
- [Things: Repeating to-dos](https://culturedcode.com/things/support/articles/2803564/) (Cultured Code help)
- [Things URL scheme docs](https://culturedcode.com/things/support/articles/2803573/) (Cultured Code; for when/deadline limits)
- [Search results on Things repeat modes incl. Peter Akkies course](https://courses.peterakkies.net/courses/1124357/lectures/24157085) (secondary, training course; seen only in search snippet)
- [Microsoft Q&A: recurrence based on completion date](https://learn.microsoft.com/en-us/answers/questions/4611680/microsoft-todo-recurrence-based-on-completion-date) (secondary, user forum; seen via search snippet)
- [TickTick: Set up recurring tasks](https://help.ticktick.com/articles/7055782206349770752) (TickTick help; seen via search snippet)
- [prabhuakshay/nudge issue #8](https://github.com/prabhuakshay/nudge/issues/8) (secondary, GitHub reverse engineering of TickTick)
- [Apple Community: repeat from completion date](https://discussions.apple.com/thread/255897851) (secondary, user forum; seen via search snippet)

### Dates and reminders

**The question:** How do you separate "when it must be done", "when I plan to do it" and "when to nudge me", parse typed dates (including Dutch), and actually deliver reminders from a PWA without causing fatigue?

**What exists:**

- **Things "When" vs "Deadline" (official URL-scheme docs).** `when` schedules the item (today, tomorrow, evening, anytime, someday, or a date). A date-time in `when` also sets a reminder. `deadline` is a separate field. Reminders are tied only to `when`, not to the deadline. Things' repeat help adds "days earlier": the item shows up before its deadline.
- **Todoist** has a due date (with optional time) and, separately, a deadline. I could not fetch the official deadline article, so details of that split are unverified. Reminders are a separate concept; the available pages did not say whether a reminder on a shared task goes to everyone or only to its creator.
- **Apple Reminders (official):** notifications you set are not shared with others. Shared-list notifications are only "adding reminders" and "completing reminders", toggled per list. iOS 17+ has an "Early Reminder" for assigned tasks.
- **Overdue:** Todoist moves overdue tasks to Today and offers reschedule/postpone. Postponing an overdue repeat goes to tomorrow. To Do's My Day does not auto-carry overdue tasks (see Planning rituals).
- **Natural-language parsing, chrono (official README).** Default is international English. Dutch (`nl`) is listed as fully supported. German, Spanish, Portuguese are partial. Custom parsers and refiners can be added. Options: `forwardDate`, a reference date and a timezone, strict vs casual mode. I did not test Dutch quality. Ambiguities such as "volgende vrijdag" (next Friday) and day-month vs month-day order are things to test. Todoist's `every!`/`after` syntax shows that recurrence phrases need their own grammar beyond date parsing.
- **Web push on iOS (WebKit official blog).** Works from iOS/iPadOS 16.4 for Home Screen web apps only (manifest `display: standalone/fullscreen`). Permission must be requested on a direct user gesture. Uses standard Web Push through APNs.
- **Reliability (secondary: tappwa, progressivewebapps, Apple developer forum threads).** Reports of push working for a while then stopping. Causes cited: subscription decay when the app is not opened for weeks, WebKit dropping subscriptions after pushes that do not show a notification (silent push), deleting the home-screen icon removes the subscription, token changes. Mitigations cited: always call showNotification, delete subscriptions on 404/410, re-check the subscription at each launch, consider Declarative Web Push (iOS 18.4+). EU: one source says iOS 17.4 removed standalone PWAs there; not verified against later Apple changes.
- **Snooze / fatigue:** I did not find a solid primary source on snooze design or notification fatigue for task apps. Not covered here.

**For Tayaway:** Tayaway already sends push for chore rosters, so it has the delivery plumbing and the iOS caveats. A reminder that silently fails on iOS is worse than none, so a visible in-app overdue/Today state should not depend on push. The Things split (a plan date separate from a hard deadline) is the best-known answer to "due date overload", but a simple shared list may be fine with just one optional due date plus one optional reminder time. Decide early whether reminders are personal (Apple) or go to the assignee.

**Sources:**

- [Things URL scheme](https://culturedcode.com/things/support/articles/2803573/) (Cultured Code help)
- [chrono README](https://github.com/wanasit/chrono) (GitHub, official)
- [WebKit: Web Push for Web Apps on iOS and iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) (Apple WebKit, 2023)
- [Apple: Share and assign reminders](https://support.apple.com/en-sg/105124) (Apple support)
- [Web Push on iOS and Safari: requirements, limits, debugging](https://progressivewebapps.com/background/ios-web-push/) (secondary blog; search snippet only)
- [Apple Developer Forums: PWA push notification issues iOS 16.4+](https://developer.apple.com/forums/thread/728796) (secondary, forum; search snippet only)
- [iOS PWA limitations in 2026](https://tappwa.com/blog/ios-pwa-limitations-2026) (secondary blog; search snippet only)

### Planning rituals

**The question:** Does a daily "pick what I'll do today" step make people keep using a task app, and how do apps build it without turning it into a chore?

**What exists:**

- **Microsoft To Do, My Day.** A smart list that is blank each day. Per a Microsoft Q&A answer quoting the help text: My Day resets every night; unfinished items are saved to the Tasks list and offered as suggestions the next day. Suggestions (lightbulb icon) include tasks due today or later, overdue ones, ones moved to My Day but not finished, and others that may be relevant. A third-party guide says overdue tasks do not carry over by themselves. A secondary source says daily repeating tasks are suggested each morning. I could not open the official Microsoft page directly (404); these are via search summaries.
- **Things.** `when` values are today, evening ("This Evening"), anytime, someday, or a date (official URL-scheme docs). Repeat copies are added to Today when they come due. I could not fetch an official description of how Today treats unfinished items.
- **Todoist Today.** Shows the user's tasks due today plus overdue. A GitHub issue (secondary) says Today shows tasks assigned to you and unassigned tasks by default, not those assigned to others. A Todoist page says Today and Upcoming mix personal and team tasks.
- **GTD (secondary: several productivity blogs).** Inbox cleared daily. A weekly review: get clear (empty inboxes), get current (update lists), get creative. Someday/Maybe is the release valve for items you will not commit to. Sources warn that an unreviewed Someday list becomes a "guilt pile", and that skipped reviews make the system decay because the inbox grows too large to face. One suggests "promote one, bin one".
- **Retention:** I found no hard data linking a daily ritual to retention. The only evidence is practitioner opinion: a fixed routine removes the decision cost, and a trusted, current list is what makes people open the app. Treat that as plausible, not measured.

**For Tayaway:** The pattern to note is "an empty-by-default daily view that you fill on purpose", which keeps the full list from nagging. In a shared household this is naturally personal (my day, not ours), which means per-user state on shared items (see next topic). Someday is cheap to build and directly helps To Do refugees with stale items. An evening/morning prompt may overlap with existing reminders for chores. Avoid a ritual that needs setup before the app is useful.

**Sources:**

- [Microsoft support: My Day in Outlook](https://support.microsoft.com/en-us/outlook/create-and-manage-task-lists-with-my-day-in-outlook) (Microsoft; seen via search summary only)
- [Things URL scheme](https://culturedcode.com/things/support/articles/2803573/) (Cultured Code)
- [Things: repeating to-dos](https://culturedcode.com/things/support/articles/2803564/) (Cultured Code)
- [Todoist-enhanced issue #203](https://github.com/julesvbertolino/todoist-enhanced/issues/203) (secondary, GitHub; observed Today behaviour)
- [Weekly review habit, FacileThings](https://facilethings.com/blog/en/the-weekly-review-habit) (secondary blog; search snippet)
- [What is Someday/Maybe, GTD Brain](https://gtdbrain.com/blog/what-is-someday-maybe-in-gtd) (secondary blog; search snippet)

### Shared task accountability

**The question:** In a list shared by a few people, who is responsible for each task, how do others see who did what, and which parts of a task are personal versus shared?

**What exists:**

- **Todoist (official help).** One assignee per task, on purpose: "a single person is always clearly responsible". For group work, split into sub-tasks or duplicate per person. Unassigned is allowed. Anyone in the shared project can complete tasks. Assignees get an email or push notification. People tagged in comments are notified, and you choose who to notify when you comment. Roles are set per person in team projects. Comments and files attach to tasks. Not confirmed from official pages: who gets notified on completion, and which fields are personal.
- **Microsoft To Do (secondary: blogs, Q&A).** One assignee per task. Assigned tasks appear in a personal "Assigned to me" smart list and the assignee is notified. Any list member can edit and complete. Several sources say you cannot see who completed or deleted a task. No "completed by X" notice found for the assigner. Moving the task to another list removes the assignment. Note this is blogs only; I found no official page.
- **Apple Reminders (official).** You can only assign after sharing the list. The steps pick one person (not stated explicitly). Collaborators can add, delete and complete; no view-only level is described. Shared-list notifications cover adding and completing, toggled per list under Manage Shared List. Personal alert times are not shared.
- **Per-user state on shared items:** Reminders' notification times are personal. Todoist's Today view is personal (filtered to you plus unassigned). Whether To Do's "Important" and My Day flags are personal or shared on a shared list was not verified from an official source. My Day is described as the user's own list, so it is very likely personal; treat as unverified.

**For Tayaway:** Tayaway tasks already record who added them. Adding "who completed it" is cheap and is the thing both To Do and Reminders are criticised for lacking. A single optional assignee with "unassigned = anyone" matches all three big apps. Notification on assign and on complete should be opt-out per workspace or per list (Apple's model), since a couple's list can get noisy. Whether a repeating task can take turns between people is open; chore rosters rotate only within an event. Personal views (My Day, Today) need per-user state on a shared item, which Tayaway does not have today.

**Sources:**

- [Todoist: why can't I assign a task to multiple people](https://www.todoist.com/help/articles/why-cant-i-assign-a-task-to-multiple-people-zezZEOxa) (Todoist help)
- [Todoist: collaborate with your team](https://www.todoist.com/help/articles/collaborate-with-your-team-in-todoist-L45gVyFhV) (Todoist help)
- [Apple: Share and assign reminders](https://support.apple.com/en-sg/105124) (Apple support)
- [Microsoft Q&A: completion notification for assigned tasks](https://learn.microsoft.com/en-us/answers/questions/4618865/not-receiving-a-completion-email-notification-when) (secondary; search snippet)
- [How to assign tasks in Microsoft To Do, La De Du](https://ladedu.com/how-to-assign-tasks-in-microsoft-to-do/) (secondary blog; search snippet)
- [Todoist-enhanced issue #203](https://github.com/julesvbertolino/todoist-enhanced/issues/203) (secondary, GitHub)

### Completed tasks and clutter

**The question:** Where do finished tasks go, how do you find them again, and how does a person with hundreds of stale imported tasks get back to a usable list?

**What exists:**

- **Todoist (official help via search).** Completed tasks are stored. Show them per project through Display menu, "Completed tasks". Also visible in Reporting. Completed recurring tasks show in Today, Upcoming and calendar layouts. You restore a task by unchecking it. Sections can be archived. Completed tasks stay until deleted (secondary guide).
- **Microsoft To Do (secondary: guides, Q&A).** Per-list option "Hide completed tasks"; hiding does not delete. To Do does not delete completed tasks automatically. One user reports the option missing on the main Tasks list.
- **Importers (secondary: BetaNews, Neowin, Akiflow, others; Todoist importer launched 2026-11-21 per most sources).** Todoist's importer copies chosen lists with due dates, reminders, steps. Steps become sub-tasks, notes become descriptions, Important becomes priority 1, categories become labels. Unsupported repeat schedules import as one-time tasks. Shared lists must be re-shared. Free Todoist allows 5 personal projects, which many lists exceed. CSV import is capped at 300 tasks per project. One source (usecarly, 2026-11-19) predates the importer and says none exists.
- **Triage of stale tasks:** No source gave concrete triage UX. GTD sources recommend Someday/Maybe plus "promote one, bin one" and a regular review.

**For Tayaway:** An importer will bring in long lists with many completed and ancient items. Completed tasks need to be hidden by default but findable (per-list toggle, "completed by whom and when"). Check whether Tayaway's list size, sync cost and the pool format handle several hundred items per list. Bulk actions (select many, move to Someday, delete, complete) matter more than clever archiving. Preserve due dates and notes on import, and be explicit about what is dropped (unsupported repeats, shared membership).

**Sources:**

- [Todoist: view completed tasks](https://www.todoist.com/help/todoist/features/view-completed-tasks-in-todoist-J19h2s) (Todoist help; search snippet)
- [Windows Report: hide completed tasks in To Do](https://windowsreport.com/microsoft-to-do-hide-completed-tasks/) (secondary blog; search snippet)
- [BetaNews: Todoist import tool for To Do users](https://betanews.com/article/todoist-launches-new-import-tool-to-help-microsoft-to-do-users/) (secondary news; search snippet)
- [Neowin: Microsoft responds to To Do shutdown](https://www.neowin.net/news/microsoft-responds-to-to-do-shutdown-as-todoist-and-superlist-offer-easy-migration-options/) (secondary news; search snippet)
- [Akiflow: export Microsoft To Do](https://akiflow.com/blog/export-microsoft-to-do) (secondary blog; search snippet)
- [GTD Brain: Someday/Maybe](https://gtdbrain.com/blog/what-is-someday-maybe-in-gtd) (secondary blog)

### Importing from Microsoft To Do

**Microsoft Graph To Do API (v1.0)**

- Auth: delegated permissions work for both work/school and personal Microsoft accounts. Least privilege for reading is `Tasks.Read` (`Tasks.ReadWrite` for write). Application permission `Tasks.Read.All` exists for the work/school side only. Endpoint `GET /me/todo/lists/{id}/tasks`. Source: list-tasks docs. A secondary issue thread adds that work/school tenants may need admin consent or publisher verification, and that a shared-list scope `Tasks.Read.Shared` exists (Vikunja requests it, so it is real in practice).
- `todoTaskList`: `displayName`, `isOwner`, `isShared`, `wellknownListName` (`none`, `defaultList`, `flaggedEmails`). Nothing about members, roles or invitations.
- `todoTask`: `title`, `body` (text or HTML), `bodyLastModifiedDateTime`, `categories` (names of Outlook categories), `status` (`notStarted`, `inProgress`, `completed`, `waitingOnOthers`, `deferred`), `importance` (low/normal/high), `dueDateTime`, `startDateTime`, `completedDateTime`, `reminderDateTime` plus `isReminderOn`, `recurrence`, `hasAttachments`, `createdDateTime`, `lastModifiedDateTime`. Each date carries a time zone. The id changes when a task moves list.
- Related: `checklistItem` (steps: `displayName`, `isChecked`, `checkedDateTime`, `createdDateTime`; one level, fetched per task), `linkedResource` (links to sources such as emails or apps), `taskFileAttachment` (`name`, `contentBytes`, `contentType`, `size`). Delta query and open extensions are supported.
- Recurrence uses `patternedRecurrence`, the same shape as calendar events. Pattern types: `daily`, `weekly` (with `daysOfWeek`, `firstDayOfWeek`), `absoluteMonthly` (day of month), `relativeMonthly` (for example second Thursday), `absoluteYearly`, `relativeYearly`, each with an `interval`. I did not fetch `recurrenceRange` (end date, count, none). The pages say nothing on whether a rule repeats from due date or from completion. A secondary source says completing a task creates the next occurrence server-side. A separate secondary issue lists "repeat after completion distinguishable" as unknown. Treat as unverified.
- Gaps (secondary sources agree, Microsoft does not document it): My Day membership is not in the schema. It is stored client-side as a `CommittedDay` date and written through an undocumented Substrate endpoint. Manual sort order is not documented. Shared-list membership and per-task assignees are not exposed. Special lists such as My Day and Flagged email may be missing from the lists call by design. A community thread reports some ordinary lists missing from `GET /me/todo/lists` for a personal account, with no cause found.
- Attachments: the exporter below says that on personal accounts Graph does not return attachment names with read-only access. Another secondary issue says files can be up to 25 MB. Neither confirmed in Microsoft's docs.
- Microsoft's own export path found in the docs: a PST download via Purview eDiscovery, with a property mapping table. That is a work/school admin route, not for personal accounts (my inference from the Purview route; not verified).

**What existing importers do**

- Todoist (official page): sign in with Microsoft, read-only access, choose lists, runs in the background, emails a summary. Repeating tasks that can be matched keep their schedule. Unmatched ones are copied as one-time tasks. Reminders and files over plan limits are skipped. Re-importing makes duplicates. Copying a shared list invites nobody. Free on every plan.
- TickTick: no official description of what transfers. Secondary sources say it imports everything into a "Microsoft To Do" folder, and you cannot pick lists. Sources disagree on whether the web version signs in or needs an uploaded file. Repeats, steps and reminders are named as the things that break. Free-plan limits (9 lists, 99 tasks per list, 2 reminders per task) per a secondary source.
- Super Productivity and Vikunja: see their sections above. Super Productivity keeps unsupported repeat rules as text in the notes, which is a useful loss-reporting pattern. Vikunja flattens repeats to seconds.
- todo-exit (community, unofficial, GitHub): web app or .NET CLI, uses read-only `Tasks.Read`, device-code sign-in. Outputs raw `archive.json`, Markdown per list, Todoist CSV, `tasks.csv`, and `report.md` listing what each format cannot carry. Exports steps, notes, links, due dates, optional completed tasks. Drops reminders, start dates, attachments, checked steps in the Todoist CSV. Approximates some repeats. Does not download attachments. Tested on one personal account only. In that account 18 of about 12,700 tasks could not be returned correctly by Graph. Todoist caps 300 tasks per project, so long lists are split.
- Common losses across importers: recurrence detail, reminders (especially on repeating tasks), attachments, My Day, task order, completed tasks (often optional), shared-list membership.

**Microsoft's promised export**

- Official support page: Microsoft "will provide a way to export your To Do data before the apps retire." It gives no format, scope or date. An export does not move tasks into Planner and "doesn't make the content importable into other apps". Secondary search results as of 10 Dec 2026 confirm nothing is released yet.
- Existing To Do tasks and lists do not migrate to Planner. Shared-list membership, assignments and permissions do not transfer. Planner is not available for personal accounts. File attachments are not supported on tasks in the new Planner-backed private plan.

**When the API stops**

- Verified (Microsoft support page): the To Do apps retire on 2027-06-30. The To Do service, APIs and sync retire later "on separate timelines" to be announced. The page does not name Microsoft Graph.
- Not verified: any Graph shutdown date. Secondary sources say none is announced. Tayaway's importer should not assume Graph works after 2027-06-30, and should treat the live window as unknown.
- Implication from what is exposed: an import path via Graph is feasible for personal accounts with `Tasks.Read` delegated sign-in. The reliable payload is lists, tasks, steps, notes, dates, importance, simple recurrence. A shared list arrives as one user's copy with no members.

**For Tayaway:** A Graph-based importer is feasible now with one read-only sign-in, and Microsoft's export promise is vague enough that a hand-rolled one may be the only option for personal accounts. Everything important for a shared list (membership, assignee, My Day) is not available, so expect users to re-invite partners and rebuild shared lists. Recurrence needs a clear loss policy: a weekly multi-day or relative-monthly rule can round-trip only if the target repeat model has those shapes, and importers that cannot do so should keep the rule text in notes and keep the next due date, as Super Productivity does. Provide a report of what was not imported.

**Sources:**

- [todoTask resource](https://learn.microsoft.com/en-us/graph/api/resources/todotask?view=graph-rest-1.0) (Microsoft docs, updated 2026-10-22)
- [todoTaskList resource](https://learn.microsoft.com/en-us/graph/api/resources/todotasklist?view=graph-rest-1.0) (Microsoft docs)
- [List tasks, permissions table](https://learn.microsoft.com/en-us/graph/api/todotasklist-list-tasks?view=graph-rest-1.0) (Microsoft docs)
- [checklistItem](https://learn.microsoft.com/en-us/graph/api/resources/checklistitem?view=graph-rest-1.0) (Microsoft docs)
- [taskFileAttachment](https://learn.microsoft.com/en-us/graph/api/resources/taskfileattachment?view=graph-rest-1.0) (Microsoft docs)
- [recurrencePattern](https://learn.microsoft.com/en-us/graph/api/resources/recurrencepattern?view=graph-rest-1.0) (Microsoft docs)
- [patternedRecurrence](https://learn.microsoft.com/en-us/graph/api/resources/patternedrecurrence?view=graph-rest-1.0) (Microsoft docs)
- [To Do API overview, PST mapping](https://learn.microsoft.com/en-us/graph/todo-concept-overview) (Microsoft docs)
- [To Do to Planner](https://support.microsoft.com/en-us/planner/to-do-to-planner) (Microsoft support, official retirement and export statement)
- [Todoist Microsoft To Do importer](https://www.todoist.com/importer/microsoft-todo) (Todoist, official)
- [todo-exit](https://github.com/milanm/todo-exit) (community project README)
- [Septena importer spec, issue 52](https://github.com/septena/septena/issues/52) (secondary, GitHub issue)
- [Setting My Day from your own Entra app](https://dszp.dev/2026/05/25/my-day-microsoft-to-do-entra-app/) (secondary, blog, 2026-05-25)
- [Graph lists missing thread](https://techcommunity.microsoft.com/discussions/to-do/graph-api-1-0---listing-lists-doesnt-return-all-lists-todotasklist/4435385/replies/4438658) (secondary, Microsoft Tech Community forum)
- [Microsoft To Do API: How to Read and Write Tasks](https://www.usecarly.com/blog/microsoft-to-do-api/) (secondary, blog; flagged by itself as needing verification)
- [Search result summaries on TickTick import and retirement](https://www.breeze.pm/articles/microsoft-to-do-retiring) (secondary; only seen through search snippets)

## Cross-cutting themes

- **Free sharing decides the couple case.** Wunderlist put assignment behind Pro, TickTick's free plan shares with one other person, Todoist caps free projects at five, and Sweepy and Tody charge for a second household member. Every paywall on sharing shows up as a complaint. The shutdown thread is price-sensitive: Todoist at USD 7 a month is "not a chance" for people who used To Do's free basics.
- **Repeats have three anchors, and To Do offered one.** From the schedule (`every`), from completion (`every!`), and from the schedule but skipping what was missed. To Do repeats only from the due date and piles up missed daily tasks. "Repeat from completion" is its longest-standing request. Todoist, TickTick, Things, Vikunja and Super Productivity all offer it.
- **One assignee, unassigned means anyone.** To Do, Todoist and Apple Reminders converge on a single optional assignee, notified alone, with an "Assigned to me" view. What To Do and Reminders lack is a record of who completed a task.
- **Personal state lives on shared items.** My Day, Todoist's Today, and Apple's alert times are per person even when the task is shared. Every shared app that has a daily view has to answer "mine or ours" per field.
- **Chores and tasks are different objects.** Chore apps repeat by time since last done, rotate people and track fairness. Task apps do one-offs and fixed repeats. Cozi, Any.do and TickTick (habits) keep the two apart. Donetick is the counter-example: one object, with a one-off task as a chore that repeats "once", at the cost of a model that keeps growing (points, approval, adaptive schedules).
- **Every importer loses the same things.** Shared-list members, assignees, My Day, manual order, attachments and repeat detail. The Graph API doesn't expose the first four. The better importers say what they dropped: todo-exit writes a report, and Super Productivity keeps unsupported repeat rules as text in the notes.
- **Setup is where couples drop off.** Keep and AnyList win with no required fields and an invite as the only setup. Cozi and Keep show that a shared list's real-time "my partner added it while I was in the shop" is the moment it becomes useful.
- **Tasks want to be on the calendar.** The most-upvoted comment in the shutdown thread mourns dated tasks beside appointments. Google Tasks puts dated tasks on the Calendar grid, Things shows today's events above today's tasks, and Cozi places to-dos next to the calendar.
- **Trust is a feature.** People on their second forced move pick open-source or local-first apps "to own their data". A plain export is part of the answer.

## Where sources disagree

- **Assign or claim.** Todoist and Reminders assign one owner and notify them. The Fair Play method argues that owning a task means noticing and planning it, not only doing it, and a vendor (Relia) argues that assigning keeps one partner as manager and prefers claiming from a shared pile. Evidence on both sides is vendor writing.
- **Skip missed occurrences or pile them up.** Todoist and Vikunja's default skip forward and never schedule into the past. To Do and (reportedly) Things "Regularly" create one overdue item per missed occurrence.
- **One row that moves, or a template that spawns copies.** Todoist, TickTick, To Do and Vikunja keep one task whose date moves. Things and Super Productivity spawn a copy per occurrence from a template, which keeps history and a place to edit the rule but adds a concept.
- **One date or two.** To Do and Google Tasks have one due date. Things separates when you plan to do it from the deadline, and Todoist added a separate deadline. The split is what Things users praise, and it adds a field to every task.
- **Import once or keep syncing.** Todoist and TickTick copy once. Superlist syncs both ways with To Do, which eases the trial but ends when To Do does.
- **Everyone edits everything, or roles.** To Do, Apple Reminders and Cozi give every member full rights. Vikunja has read, write and admin; TickTick has read-only and comment-only members. Households in these sources rarely ask for roles; one Cozi review asks for private views instead.

## Implications for Tayaway

Open questions for the spec, with what the sources suggest. None is decided here.

1. **Positioning.** The gap is simple and shared, with free sharing. The [must-haves](#must-haves-for-to-do-refugees) list is what a To Do user notices missing on day one: due date, reminder, repeat, steps, notes, important, a planned view, My Day, assignment with "Assigned to me", list groups, import.
2. **Import before June 2027.** A Graph importer with delegated `Tasks.Read` works for personal accounts today, and Microsoft's export can't be relied on. The window after 2027-06-30 is unknown. A shared list arrives as one person's copy, so the import flow needs a one-step "invite your partner" afterwards. Imports bring hundreds of stale and completed items, which raises triage (hide completed, bulk actions, a Someday place) and a check that a list of several hundred items syncs and renders well.
3. **Repeats.** Which anchors to offer (schedule, completion), whether missed occurrences are skipped, and one row versus copies. The workspace already has a `timezone`, which may answer "whose time zone" for all-day dates in a shared list.
4. **Household chores.** Chore rosters belong to an event: a closed date range of daily slots for the attendees. Outside an event a roster becomes a repeating task, so household chores are likely repeating tasks (perhaps from completion) with an optional "take turns" rule. Donetick shows which questions a "take turns" rule must answer: does the turn move on from the assignee or from whoever did it, does a skip pass the turn, what happens to a task completed more than one cycle late, and who inherits a leaving member's turn. Also open: how to name the two so users don't meet "chores" twice.
5. **Assignment and notifications.** A single optional assignee is the convergent answer. Open: claim versus assign, recording who completed a task (cheap, and a known To Do gap), and per-list or per-person switches for "notify on add" and "notify on complete" (Apple's model).
6. **Personal state on shared tasks.** My Day, a personal Today and personal reminder times need per-user rows on shared items, which Tayaway doesn't have. Sync Engine v2 scopes changes per workspace, so rows only one member may see need a design there (see [`doc/sync/spec.md`](../sync/spec.md)).
7. **Reminders on a PWA.** iOS delivers web push only to Home Screen apps, and subscriptions reportedly decay. Reminders can reuse the chore-roster push plumbing, but the in-app Today and overdue state must not depend on push arriving.
8. **Typing dates.** chrono lists Dutch as supported. Repeat phrases ("every other Tuesday", "elke week") need their own grammar on top. Dutch quality is untested.
9. **Calendar.** Showing dated tasks on Tayaway's existing calendar answers the thread's most-upvoted complaint and is something the simple apps lack.
10. **Scope edges.** Comments per task (Wunderlist had them, To Do never did, Tayaway has no comment threads yet), grocery lists (a different shape: no dates, items re-added; Cozi and AnyList keep them separate), and per-workspace feature switches so a tasks-only workspace stays uncluttered.
11. **Evidence gaps.** What couples need comes almost entirely from vendor marketing, and no source measures whether a daily ritual helps retention. Talking to a few real sharing households, or To Do users in the owner's circle, would test the spec's assumptions more than further desk research.
