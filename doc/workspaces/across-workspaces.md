# Across workspaces

**Status (2026-12-22):** steps 1 and 2 are built, and the first PR of step 3
(lists read from the current workspace). Next: follow and cache every workspace.

Today the app has a current workspace: you pick one in the switcher and
everything you see belongs to it. We want to drop that. You see what you can
see in every workspace you belong to, with labels to tell them apart and a
way to hide the workspaces you don't want in view.

The people Tasks is for mostly have two or three workspaces: a shared
household, maybe a personal one, maybe a group trip. What's due, or what's
coming up, is one question for them, and switching workspaces to answer it
is the friction the personal overview was meant to remove.

## What the current workspace does now

It does three jobs at once:

- **Sync:** the app follows only the current workspace's scope, and loads
  only that one from the offline cache. Switching unfollows the previous one.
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

1. **The workspace in the address for workspace pages.** *(Built.)* Members and Settle
   up move to `/workspaces/:id/members` and `/workspaces/:id/settle-up`; the
   old paths redirect to the current workspace's. Opening one makes its
   workspace current, and switching workspaces moves the address along, so
   the address and the switcher never disagree. A workspace you're not in
   gives you your own instead.
2. **Events find their workspace from the event.** *(Built.)* Catching up an event's
   workspace reads the event's `workspaceId`, not the current workspace.
   For an event the device lacks, the server says which workspace it's in,
   and that workspace becomes current, so a link to an event works from any
   workspace. Offline, only the current workspace's events open, until step 3
   loads the others too.
3. **Sync every workspace you belong to.** Follow each workspace's scope and
   load each from the offline cache. Nothing changes on screen. Measure
   start-up and connection load with a user in ten workspaces before going
   on: if it's too much, hiding a workspace (step 5) also stops syncing it.
   From here pages can read their workspace from the address alone.

   In two PRs:

   1. **Read lists from the current workspace.** *(Built.)* Lists that took everything
      loaded filter by workspace first, or they'd show every workspace's
      events once those are there. `otherWorkspaceLoaded.spec.ts` checks that
      every page shows the same with a second workspace loaded.
   2. **Follow and cache them all.** The current workspace loads first, so
      having more of them doesn't slow down opening the app. Switching no
      longer clears or unfollows anything, and "synced" is kept per workspace
      instead of once for the app. Ends with the measurement above.

4. **Tasks across workspaces.** Lists grouped under a workspace heading when
   more than one workspace has lists; Planned rows name the workspace next to
   the list; "Assigned to me" covers everything. A new list goes into the
   workspace used last, with a choice only when there is one. This is the
   personal overview. A new task has to be filed under its list's workspace,
   on the device and in the queue: without a workspace of its own it now goes
   under the current one.
5. **Hide workspaces.** A personal setting, like reminders. Tasks says when
   something is hidden, since a workspace that silently drops out of view is
   the way this design lets people down.
   If hiding also stops syncing, data still on its way for a workspace the
   app no longer follows has to be ignored.
6. **Home and Events across workspaces,** with the same labels and filter.
7. **Retire the switcher.** What's left of the current workspace is the
   default for new things; workspace pages are reached from labels and the
   menu.

## Labels

A workspace's name, perhaps with a small colour mark, next to the things that
belong to it, and only when more than one workspace is in view: someone with
one workspace sees nothing new. Grouping by workspace, as in Lists, reads
better than a label on every row.

## Open questions

- Does anyone end up in many workspaces, for example one per event? That
  decides whether syncing all of them is fine (step 3).
- Should hiding a workspace also mute its reminders and notifications, or
  only take it out of view?
