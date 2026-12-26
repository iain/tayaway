import { describe, expect, it } from 'vitest'
import { formatAmount, parseAmount } from './format'

describe('formatAmount', () => {
  describe('default locale (en-US)', () => {
    it('formats a whole number', () => {
      expect(formatAmount(10)).toBe('€10.00')
    })

    it('formats a value with one decimal place', () => {
      expect(formatAmount(12.5)).toBe('€12.50')
    })

    it('formats a value with two decimal places', () => {
      expect(formatAmount(99.99)).toBe('€99.99')
    })

    it('formats zero', () => {
      expect(formatAmount(0)).toBe('€0.00')
    })

    it('renders a thousands separator for large amounts', () => {
      expect(formatAmount(1234.56)).toBe('€1,234.56')
    })
  })

  describe('locale variations', () => {
    it('uses comma decimals and dot thousands for nl-NL', () => {
      const formatted = formatAmount(1234.56, 'nl-NL')
      expect(formatted).toContain('1.234,56')
      expect(formatted).toContain('€')
    })

    it('places the currency after the number in fr-FR', () => {
      const formatted = formatAmount(42.5, 'fr-FR')
      expect(formatted.indexOf('€')).toBeGreaterThan(formatted.indexOf('42'))
      expect(formatted).toContain('42,50')
    })
  })
})

describe('parseAmount', () => {
  it.each([
    ['12', 12],
    ['12.5', 12.5],
    ['12,50', 12.5],
    [' 12,50 ', 12.5],
    ['12,', 12],
    [',50', 0.5],
    ['0', 0],
    ['1.234', 1234],
    ['1,234', 1234],
    ['1.234,50', 1234.5],
    ['1,234.50', 1234.5],
    ['1.234.567,89', 1234567.89],
    ['1 234,50', 1234.5],
  ])('reads %s', (text, amount) => {
    expect(parseAmount(text)).toBe(amount)
  })

  it.each([
    '',
    '.',
    'abc',
    '-5',
    '12 euro',
    '12 50',
    '0.125',
    '1.2345',
    '1,234.567',
  ])("doesn't guess what %s means", (text) => {
    expect(parseAmount(text)).toBeNull()
  })
})
