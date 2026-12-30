# Across workspaces

**Status (2026-12-30):** steps 1, 2 and 3 are built: the app holds every
workspace, and still shows one at a time. Next: Tasks across workspaces.

Today the app has a current workspace: you pick one in the switcher and
everything you see belongs to it. We want to drop that. You see what you can
see in every workspace you belong to, with labels to tell them apart and a
way to hide the workspaces you don't want in view.

The people Tasks is for mostly have two or three workspaces: a shared
household, maybe a personal one, maybe a group trip. What's due, or what's
coming up, is one question for them, and switching workspaces to answer it
is the friction the personal overview was meant to remove.

## What the current workspace does now

It did three jobs at once, of which the last two are left:

- **Sync:** the app follows and caches every workspace. The current one only
  loads first (since step 3).
- **Pages:** the workspace-level pages (Dashboard, Events, Tasks, Members,
  Settle up) show the current workspace.
- **New things:** a new event, list or task goes into the current workspace.

Event pages already carry the event in their address, so they stay as they
are. `/chores` only redirects to the current event's chores, so it isn't a
workspace page.

## What stays per workspace

Some things only make sense inside one workspace and never merge:

- **Settle up:** adding up money across unrelated groups is wrong.
- **Members** and the workspace's settings.
- **Creating:** anything new needs a workspace to belong to.

These name their workspace in the address instead of relying on a hidden
selection.

## Steps

Each step can be merged on its own; stopping after any of them leaves the app
whole.

1. **The workspace in the address for workspace pages.** _(Built.)_ Members and Settle
   up move to `/workspaces/:id/members` and `/workspaces/:id/settle-up`; the
   old paths redirect to the current workspace's. Opening one makes its
   workspace current, and switching workspaces moves the address along, so
   the address and the switcher never disagree. A workspace you're not in
   gives you your own instead.
2. **Events find their workspace from the event.** _(Built.)_ Catching up an event's
   workspace reads the event's `workspaceId`, not the current workspace.
   For an event the device lacks, the server says which workspace it's in,
   and that workspace becomes current, so a link to an event works from any
   workspace. Since step 3 that also works offline.
3. **Sync every workspace you belong to.** _(Built.)_ Follow each workspace's scope and
   load each from the offline cache. Nothing changes on screen. Measure
   start-up and connection load with a user in ten workspaces before going
   on: if it's too much, hiding a workspace (step 6) comes before step 5,
   and also stops syncing it.
   From here pages can read their workspace from the address alone.

   In two PRs:

   1. **Read lists from the current workspace.** _(Built.)_ Lists that took everything
      loaded filter by workspace first, or they'd show every workspace's
      events once those are there. `otherWorkspaceLoaded.spec.ts` checks that
      every page shows the same with a second workspace loaded.
   2. **Follow and cache them all.** _(Built.)_ The current workspace loads first, so
      having more of them doesn't slow down opening the app. Switching no
      longer clears or unfollows anything, and "synced" is kept per workspace
      instead of once for the app. Ends with the measurement above.

      While an event's page is open, its workspace is the current one, as
      changes are still filed under that. So switching away from an event goes
      to Events. The address of Events doesn't name a workspace, so going Back
      to the event and then Forward shows Events of the event's workspace,
      until step 5 shows them together.

      **Measured** (2026-12-30, Chromium on a laptop with a local server, 300
      tasks in each workspace):

      |                              | 1 workspace | 10 workspaces |
      | ---------------------------- | ----------- | ------------- |
      | Start: Tasks shows           | 154 ms      | 159 ms        |
      | Start: everything in sync    | 184 ms      | 351 ms        |
      | Without a cache: Tasks shows | 206 ms      | 366 ms        |
      | Without a cache: received    | 157 KB      | 1.5 MB        |

      A start from the cache pulls once per workspace, and receives next to
      nothing. That is little enough to go on with step 5 before step 6. Not
      measured: a phone, or a slow network.

4. **Tasks across workspaces.** Lists grouped under a workspace heading when
   more than one workspace has lists; Planned rows name the workspace next to
   the list; "Assigned to me" covers everything. A new list goes into the
   workspace used last, with a choice only when there is one. This is the
   personal overview.

   - **Filing:** a change to a task has to be filed under its list's
     workspace. The queue files every change under the current one, ticking,
     editing and deleting included, and so does the device with a new task,
     which has no workspace of its own. Settings does the same with the
     invitations, roles and settings of a workspace that isn't the current one.
   - **Opening a task:** the sheet takes its members and time zone from the
     current workspace, so a task of another one doesn't open.
   - **Time zones:** Planned, the task rows and the schedule form use the
     current workspace's time zone, and need that of the task's workspace.
     Planned also needs a rule for "today" when the zones differ (see the
     open questions).

5. **Home and Events across workspaces,** with the same labels. Home (called
   Dashboard in the app) is what you see on opening it, so it goes before
   hiding. The menu shows Events and Tasks by what the current workspace has
   switched on; from here it shows them when any of your workspaces has.
6. **Hide workspaces.** A personal setting, like reminders, that applies to
   Tasks, Home and Events. Each says when something is hidden, since a
   workspace that silently drops out of view is the way this design lets
   people down.
   If hiding also stops syncing, data still on its way for a workspace the
   app no longer follows has to be ignored.
7. **Retire the switcher.** What's left of the current workspace is the
   default for new things; workspace pages are reached from labels and the
   menu. Three things lean on the switcher or the current workspace and need
   another place or go: the unread dots per workspace, `?workspace=` in the
   links of reminders, and the notices that say when it last synced.

## Labels

A workspace's name, perhaps with a small colour mark, next to the things that
belong to it, and only when more than one workspace is in view: someone with
one workspace sees nothing new. Grouping by workspace, as in Lists, reads
better than a label on every row.

## Open questions

- Does anyone end up in many more than ten workspaces, for example one per
  event? Up to ten, syncing all of them is fine (step 3).
- Should hiding a workspace also mute its reminders and notifications, or
  only take it out of view?
- Whose "today" groups the tasks in Planned when workspaces are in different
  time zones: each task's workspace's, or the viewer's (step 4)?
