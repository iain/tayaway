# frozen_string_literal: true

module Settlements
  # Pure-function balance and transfer math shared by Create and Preview.
  module BalanceMath
    # Raised when balance inputs are inconsistent (e.g. zero total factor on
    # an expense with participants, malformed snapshot dates). Callers should
    # catch and surface as a ServiceError so the user sees a real message
    # instead of a 500.
    class InputError < StandardError; end

    BALANCE_EPSILON = 0.005

    module_function

    # Resolve each going attendance to its concrete days, attendee identity
    # (audit: who was counted), and billing user (math: who pays). The
    # settlement stores this as an audit snapshot of who was attending when
    # the settlement locked in; the math itself always uses the *current*
    # snapshot so that drift since the last settlement is absorbed into the
    # next top-up naturally. Shares accrue per attendance — each attended
    # day is one head, guests being their own entries billed to their host
    # (doc/attendances.md).
    def snapshot_attendances(attendances, event)
      attendances.map do |attendance|
        attendee = attendance.attendee
        {
          "attendance_id" => attendance.id.to_s,
          "user_id" => attendee.user_id&.to_s,
          "guest_id" => attendee.guest_id&.to_s,
          "display_name" => attendee.display_name,
          "billing_user_id" => attendee.billing_user_id.to_s,
          "days" => attendance.effective_days(event).map(&:to_s)
        }
      end
    end

    # Compute per-user balance for the *entire* event from current state.
    #
    # balance[u] = share[u] − paid_oop[u] − sent[u] + received[u]
    #
    # Positive = u still owes, negative = u is still owed. `credited_transfers`
    # are the transfers treated as already resolving balance; the caller
    # picks the subset depending on intent. For computing the fresh transfer
    # set, pass paid/non-superseded transfers only (unpaid obligations will
    # be superseded and reissued). For gating on "anything left to do",
    # pass all non-superseded transfers (existing obligations are adequate
    # if they already cover the balance).
    def compute_balances(expenses:, current_snapshot:, participants_by_expense:, credited_transfers: [])
      share_by_user = Hash.new(0.0)
      paid_by_user = Hash.new(0.0)

      # Parse each entry's day set once up front — the split runs per
      # expense and would otherwise re-parse the same strings on every pass.
      # Current snapshots carry one entry per attendance billing its
      # billing_user_id one head per day; legacy shapes fall back to user_id
      # and may weight days with plus_ones.
      parsed_snapshot = current_snapshot.map do |rd|
        {
          "user_id" => rd["billing_user_id"] || rd["user_id"],
          "days" => parse_snapshot_days(rd)
        }
      end

      unshared = []
      expenses.each do |expense|
        if expense[:user_id]
          paid_by_user[expense[:user_id].to_s] += expense[:amount].to_f
        end
        shares = shares_of(expense, participants_by_expense[expense[:id].to_s] || [], parsed_snapshot)
        shares.each { |user_id, amount| share_by_user[user_id] += amount }
        unshared << expense if shares.empty?
      end
      refuse_unshared(unshared)

      transfer_net = Hash.new(0.0)
      credited_transfers.each do |t|
        sender = t[:from_user_id]&.to_s
        recipient = t[:to_user_id]&.to_s
        amount = t[:amount].to_f
        transfer_net[sender] -= amount if sender
        transfer_net[recipient] += amount if recipient
      end

      balances = {}
      all_users = (share_by_user.keys + paid_by_user.keys + transfer_net.keys).uniq
      all_users.each do |uid|
        raw = share_by_user[uid] - paid_by_user[uid] + transfer_net[uid]
        balance = raw.round(2).to_f
        balances[uid] = balance if balance.abs >= BALANCE_EPSILON
      end

      balances
    end

    # Who owes what for one expense, as `[user_id, amount]` pairs: one per
    # participant or attendance. Empty when nobody attends on its days. Not
    # summed per user, since adding in another order than the preview in the
    # app can come out a cent apart.
    def shares_of(expense, participants, rsvp_snapshot)
      if participants.any?
        weights = participants.map { |p| [p.user_id.to_s, p.factor] }
        if weights.sum(&:last) <= 0
          raise InputError,
                "Expense #{expense[:id]} has participants with total_factor=#{weights.sum(&:last).to_f}; cannot distribute shares"
        end
      else
        weights = attended_heads(expense, rsvp_snapshot)
      end

      total = weights.sum(&:last).to_f
      weights.map { |user_id, weight| [user_id, (weight / total) * expense[:amount].to_f] }
    end

    # Each entry's share is proportional to its head-days that fall within
    # the expense's own date window — one head per attended day, accrued to
    # the entry's billing user (parsed once in compute_balances; whole-event
    # attendances are expanded to the full event span upstream in
    # snapshot_attendances). "Come and go" partial attendance and hosted
    # guests fall out of the same proportional math, guests as their own
    # entries billing their host.
    def attended_heads(expense, rsvp_snapshot)
      window = expense[:start_date]..expense[:end_date]
      rsvp_snapshot
        .map { |rd| [rd["user_id"], rd["days"].sum { |day| window.cover?(day[:date]) ? day[:heads] : 0 }] }
        .select { |_, heads| heads > 0 }
    end

    # Whoever paid an expense nobody shares would count as owed money that
    # nobody owes, and take what others are owed. An expense and its revert
    # cancel out, so those are fine.
    def refuse_unshared(expenses)
      left_over = expenses
                  .group_by { |expense| (expense[:reverts_expense_id] || expense[:id]).to_s }
                  .values
                  .reject { |pair| pair.sum { |expense| expense[:amount] }.zero? }
      if left_over.any?
        raise InputError,
              "Nobody attends on the days of “#{left_over.first.first[:description]}”, so it can't be split. " \
              "Change its dates or people, or revert it if it's already settled."
      end
    end

    # Normalize a snapshot entry's day set into `[{ date: Date, heads: Integer }]`.
    # Accepts the current flat `days` shape (`[iso_string]`, one head per day —
    # guests are separate entries), the earlier `days` object shape
    # (`[{date, plus_ones}]`, guests as per-day weights), and the oldest flat
    # `dates` shape (`[iso_string]`).
    def parse_snapshot_days(entry)
      days = entry["days"]
      if days && days.first.is_a?(Hash)
        days.map { |day| { date: date_from(day["date"]), heads: 1 + day["plus_ones"].to_i } }
      elsif days
        days.map { |value| { date: date_from(value), heads: 1 } }
      else
        Array(entry["dates"]).map { |value| { date: date_from(value), heads: 1 } }
      end
    end

    def date_from(value)
      return value if value.is_a?(Date)
      raise InputError, "Snapshot date is missing or malformed: #{value.inspect}" if value.nil? || value.to_s.empty?

      Date.strptime(value.to_s, "%Y-%m-%d")
    rescue Date::Error => e
      raise InputError, "Snapshot date #{value.inspect} is not YYYY-MM-DD: #{e.message}"
    end

    def minimize_transfers(balances)
      # Ties broken by user id so the result doesn't depend on hash order.
      # Mirrors the frontend's tie-break in utils/settlement.ts.
      debtors = balances.select { |_, v| v > 0 }.sort_by { |k, v| [-v, k] }.map { |k, v| [k, v] }
      creditors = balances.select { |_, v| v < 0 }.sort_by { |k, v| [v, k] }.map { |k, v| [k, -v] }

      transfers = []
      d_idx = 0
      c_idx = 0

      while d_idx < debtors.length && c_idx < creditors.length
        debtor_id, debt = debtors[d_idx]
        creditor_id, credit = creditors[c_idx]

        amount = [debt, credit].min.round(2).to_f

        if amount > BALANCE_EPSILON
          transfers << {
            from_user_id: debtor_id,
            to_user_id: creditor_id,
            amount: amount
          }
        end

        remaining_debt = (debt - amount).round(2).to_f
        remaining_credit = (credit - amount).round(2).to_f
        debtors[d_idx] = [debtor_id, remaining_debt]
        creditors[c_idx] = [creditor_id, remaining_credit]

        d_idx += 1 if remaining_debt < BALANCE_EPSILON
        c_idx += 1 if remaining_credit < BALANCE_EPSILON
      end

      transfers
    end
  end
end
