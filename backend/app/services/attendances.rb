# frozen_string_literal: true

module Attendances
  class << self
    # Fits a day list to its event's dates: the days within them, sorted and
    # deduplicated. All of them, or none, becomes nil, which means the whole
    # event, as in Attendances::Upsert.
    def normalize_days(event, dates)
      window = (event.start_date..event.end_date).to_a
      kept = window & Array(dates)
      if kept.empty? || kept == window
        nil
      else
        kept
      end
    end
  end
end
