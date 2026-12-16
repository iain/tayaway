import { describe, expect, it } from 'vitest'
import {
  changeState,
  connectionLabel,
  describeChange,
  progressText,
} from './syncStatusText'

describe('syncStatusText', () => {
  it.each([
    ['offline', 'Offline'],
    ['degraded', 'Connection is poor'],
    ['connected', 'Connected'],
  ] as const)(
    '[SYNC-G-1002] calls a %s connection "%s"',
    (connection, label) => {
      expect(connectionLabel(connection)).toBe(label)
    }
  )

  it.each([
    ['POST', 'expense', 'New expense'],
    ['DELETE', 'expense', 'Deleted expense'],
    ['PUT', 'expense', 'Changed expense'],
    ['PATCH', 'expense', 'Changed expense'],
    ['POST', null, 'New change'],
  ])('[SYNC-G-1003] describes a %s of %s as "%s"', (method, label, text) => {
    expect(describeChange({ method, label })).toBe(text)
  })

  const change = {
    state: 'sent',
    stuck: false,
    held: false,
    contested: false,
  }

  it.each([
    [{ held: true, contested: true, stuck: true }, 'can still be undone'],
    [{ contested: true, stuck: true }, 'not certain until saved'],
    [{ stuck: true, state: 'queued' }, 'not getting through, still trying'],
    [{ state: 'queued' }, 'waiting to be sent'],
    [{}, 'being saved'],
  ])('[SYNC-G-1003] says a change with %o is "%s"', (overrides, text) => {
    expect(changeState({ ...change, ...overrides })).toBe(text)
  })

  it.each([
    [{ done: 0, total: 3 }, 'Sending 1 of 3'],
    [{ done: 2, total: 3 }, 'Sending 3 of 3'],
    [{ done: 3, total: 3 }, 'Sending 3 of 3'],
  ])('[SYNC-G-1007] shows progress %o as "%s"', (progress, text) => {
    expect(progressText(progress)).toBe(text)
  })
})
