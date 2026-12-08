import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { checksumOf } from './checksum'

type Vector = {
  name: string
  objects: { objectType: string; id: string }[]
  lines: string[]
}

// Shared with Sync::Checksum's spec on the server. Runs from frontend/, as
// every vitest config here does.
const vectors = JSON.parse(
  readFileSync(
    `${process.cwd()}/../backend/spec/fixtures/sync_checksum.json`,
    'utf8'
  )
) as { cases: Vector[] }

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text)
  )
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

describe('checksumOf', () => {
  for (const vector of vectors.cases) {
    it(`[SYNC-G-313] hashes ${vector.name} as the server does`, async () => {
      const expected = await sha256([...vector.lines].sort().join('\n'))

      expect(await checksumOf(vector.objects)).toBe(expected)
    })
  }

  it("[SYNC-G-313] hashes an object's content, so a copy of the same version that differs is caught", async () => {
    const list = {
      objectType: 'taskList',
      id: '1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      name: 'Groceries',
    }

    const corrupted = { ...list, name: 'Groceries (corrupted)' }

    expect(await checksumOf([list])).not.toBe(await checksumOf([corrupted]))
  })

  it('hashes the objects whatever their order', async () => {
    const a = { objectType: 'taskList', id: '1', name: 'A' }
    const b = { objectType: 'event', id: '2', name: 'B' }

    expect(await checksumOf([a, b])).toBe(await checksumOf([b, a]))
  })
})
