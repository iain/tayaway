/**
 * Format a euro amount as a locale-aware currency string. Mirrors what the
 * visible `<LedgerAmount>` renders, so screen-reader labels and other
 * string-context callers see the same digits, thousands separator, decimal
 * style, and currency placement the sighted reader does.
 *
 * The locale defaults to `'en-US'` for one-shot callers (tests, fallbacks).
 * Vue components should pass `useLocale().value` so a future user choice
 * propagates everywhere.
 */
export function formatAmount(amount: number, locale: string = 'en-US'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
  }).format(amount)
}

// Euros with thousands separators, which can be left out, and cents
const AMOUNT = /^(\d+|[1-9]\d{0,2}([.,])\d{3}(?:\2\d{3})*)?(?:[.,](\d{0,2}))?$/

/**
 * The amount someone typed, with a point or a comma before the cents, or
 * null when it isn't clear which amount they mean.
 */
export function parseAmount(text: string): number | null {
  const match = AMOUNT.exec(text.replace(/\s/g, ''))
  const euros = match?.[1]?.replace(/[.,]/g, '') ?? ''
  const cents = match?.[3] ?? ''
  if (euros || cents) {
    return Number(`${euros}.${cents}`)
  } else {
    return null
  }
}
