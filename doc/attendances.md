# Attendances

Attendance answers "who is at this event, on which days". RSVP is the _action_ of answering that question: it creates and updates attendance rows, and isn't itself a stored thing.

## Model

Two tables. One row in `attendances` per person per event; `guests` gives people who aren't members a persistent identity in the workspace.

```
guests            -- workspace-scoped identity for non-members
  id uuid PK
  workspace_id    → workspaces, cascade
  name            text
  placeholder     boolean  -- made from an anonymous plus-one count; see below
  created_by_user_id
  created_at / updated_at

attendances       -- one row per person per event
  id uuid PK      -- client-generated
  event_id        → events, cascade
  user_id         → users,  nullable ┐  CHECK: exactly one set
  guest_id        → guests, nullable ┘  NO ACTION; app-level delete guard
  host_user_id    → users; required for guest rows, NULL for member rows
  status          text: pending | going | declined
  days            jsonb, nullable -- flat ["2026-07-01", ...]; NULL = whole event
  created_by_user_id              -- who filed it (may differ from the subject)
  created_at / updated_at
  UNIQUE (event_id, user_id)  WHERE user_id  IS NOT NULL
  UNIQUE (event_id, guest_id) WHERE guest_id IS NOT NULL
```

- `days` means something only when `status = going`; on `pending` and `declined` rows it is `NULL` (a CHECK enforces it). Counting, settlement and chore availability look at `going` rows only. If a day ever needs data of its own (meals, overnight stays), `days` can become a child table.
- `host_user_id` is per event on purpose: the same guest can be brought, and paid for, by different members on different trips.
- **What someone didn't change stays as it is.** The windows for choosing days send the host only when it was changed, and `keep_days` when the days weren't: then someone who is going keeps the days they have by now, which someone else can have changed while the window was open. For someone who hadn't answered yet, saving is choosing the days shown. The windows for changing someone's days close when the event's dates change, as that clears the answers.
- Guests belong to the workspace because plus-ones are mostly recurring partners and kids. Adding a guest to an event offers known guests before making a new one. `placeholder` guests come from the time plus-ones were a number per day; they stay out of that picker until renamed.
- The statuses are the same for members and guests; what differs is _who_ changes them. A guest files nothing: members add them as `going`, a date reset parks them at `pending` until their host confirms again, and removing them makes them `declined`.
- `attendances.guest_id` is `NO ACTION`, not `RESTRICT`: `NO ACTION` checks at the end of the statement, so deleting a workspace, which cascades to both tables at once, succeeds, while deleting a guest who is still referenced fails. The app allows deleting a guest only when no attendance references them (`:has_attendances`); otherwise, rename them.

## The attendee union: containment contract

An **attendee** is the person behind an attendance row: a member (`user_id`) or a guest (`guest_id`). That union has one home and one key:

1. **The `user_id XOR guest_id` pair exists only in `attendances`.** A table that points at an attendee references `attendance_id`, never its own user/guest pair.
2. **Exactly two places look inside the union:**
   - Backend: `Attendee` (`app/models/attendee.rb`), exposed by `Attendance`, with a name, the user if there is one, and `billing_user_id`. Services, serializers and settlement use that.
   - Frontend: `useHydratedEvent` joins each attendance with its user or guest and hands components a uniform attendee.
3. Everything else (display, counting, availability, shares) uses resolved attendees and never branches on `guestId`.

Guests do lack some things (a login, push notifications, an IBAN), so a notification or payment goes to the host or is skipped. The contract covers the routine consumers.

Deliberately **not** chosen: one `people` table for members and guests. Auth, sessions, votes, notifications and payments are about users, so a person in between would force translation at every boundary and give everyone two IDs on the client. The one thing it would buy, turning a guest into a member, is a rare rewrite of a few rows.

## Who references what

**Presence references `attendances`; money and identity reference `users`.** The attendance row is where presence resolves into someone who pays.

| Table                                      | References                                                     | Why                                                |
| ------------------------------------------ | -------------------------------------------------------------- | -------------------------------------------------- |
| `chore_assignments`                        | `attendance_id`; `user_id` still mirrors it                    | Doing a chore is presence, so guests can do chores |
| `expense_participants`                     | `user_id`; `attendance_id` when guests need to be participants | Taking part is presence                            |
| `expenses` (payer)                         | `user_id`                                                      | Paying is money; guests have no account or IBAN    |
| `settlement_transfers`                     | `user_id`                                                      | Money between account holders                      |
| `votes`                                    | `user_id`                                                      | A member's decision, made before attendances exist |
| `task_items` (assignee, completed by)      | `user_id`                                                      | Tasks belong to a workspace, not an event          |
| audit, notifications, push, `created_by_*` | `user_id`                                                      | Actors are signed-in users                         |

Settlement sits on the seam. Shares accrue per attendance (each attended day is one head), then `BalanceMath` resolves each attendance to who pays for it: the member, or a guest's host. Everything after that is about users. Two things to know before changing it:

- The settlement's stored snapshot is **for auditing only**; creating, previewing and detecting drift all compute from current rows. The parser keeps accepting older snapshots, which hold `rsvps`.
- The balance math is **mirrored in `frontend/src/utils/settlement.ts`**, so both sides change in the same release or previews disagree with settlements.

## Lifecycle: rows stay, status changes

Presence-side tables reference `attendances`, so deleting a row would rewrite chore history. Rows change status instead.

- **No response yet** has two forms: no row, or a row back at `pending`. Code that asks "has this person answered?" has to handle both.
- **Declining** makes a member's row `declined`. A member can't decline while they have `going` guests (`:has_going_guests`), or their guests would keep billing a host who isn't coming, nor while they have expenses on the event (`:has_expenses`). A guest can't be `going` while their host has declined. Upserts hold the event's row lock, since these checks read each other's rows.
- **Removing a guest** makes their row `declined`. Adding them again brings the same row back to `going`.
- **Changing the event's dates or reopening the poll** keeps the people and clears the answers: every row reverts to `pending` with `days = NULL`, in the owning service's transaction (`Events::Update`, `DatePolls::Reopen`). Ordering rule: notification recipients come from the _going_ rows, so resolve them before the reset.
- **Closing a poll** makes whoever said yes to the winning dates going, and keeps the days they had picked as far as those fall within the new dates. When none do, they come to the whole event.
- **Settling** is refused while there's an expense on days nobody attends, for example after the event's dates changed: whoever paid it would count as owed money that nobody owes.
- **Hard deletes** happen only when the event, user or workspace goes.

## Sync

- `Attendances::Upsert` is the write path for members and guests alike (`EnsureMemberRow` only adds a `pending` row where something else needs one to reference). It accepts an inline `guest: { id, name }` and creates the guest in the same transaction, so a new guest with their attendance is one command that can't be half applied. Renaming and deleting a guest are separate commands.
- Upserting a person who already has a row on the event keeps that row's id and original filer; the client drops its differently numbered temporary row when the answer arrives.
- For that reason a client that gives a chore to someone whose attendance is still queued sends the person (`user_id` or `guest_id`) instead of `attendance_id`, and `ChoreRosters::FindHolder` finds their row. This is the one exception to the containment contract.
- Changes others can refuse (a guest going, a member declining) are queued as contested, so they show as not certain until confirmed (`SYNC-G-508`).

## Authorization

Any workspace member may create or change any attendance and any guest. The subject must be a member or guest of the workspace. `created_by_user_id` records who first filed the row and never changes. The guards above are policy reasons, shown as an explanation in the interface (see [authorization.md](authorization.md)).

## History

Attendances replaced an `rsvps` table with anonymous plus-one counts, in July 2026. Comments in the code still cite the phases of that migration: 1 tables, 2 backfill and dual write, 3 member readers, 4 the new write path and views, 5 settlement, 6 date resets on the server, 7 `rsvps` retired from the code, 8 chore assignments moved to `attendance_id`.

Left to do, each in its own deploy: drop the frozen `rsvps` table, and drop the `user_id` mirror on `chore_assignments`.
