// A fingerprint of a scope's state, for divergence detection (SYNC-G-313).
// Must match Sync::Checksum on the server: SHA-256 over each object's
// "type:id:updatedAt", sorted, one per line, as lowercase hex.
export async function checksumOf(
  objects: { objectType: string; id: string; updatedAt: string }[]
): Promise<string> {
  const lines = objects.map((o) => `${o.objectType}:${o.id}:${o.updatedAt}`)
  lines.sort()
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(lines.join('\n'))
  )
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
