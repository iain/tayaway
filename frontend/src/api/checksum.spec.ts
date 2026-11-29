import { describe, it, expect } from 'vitest'
import { checksumOf } from './checksum'

describe('checksumOf', () => {
  // Must match Sync::Checksum on the server
  it('hashes sorted type:id:updatedAt lines with SHA-256', async () => {
    const objects = [
      {
        objectType: 'taskList',
        id: '1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      { objectType: 'event', id: '2', updatedAt: '2026-01-02T00:00:00.000Z' },
    ]
    const expected = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(
            'event:2:2026-01-02T00:00:00.000Z\ntaskList:1:2026-01-01T00:00:00.000Z'
          )
        )
      )
    )
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')

    expect(await checksumOf(objects)).toBe(expected)
  })
})
