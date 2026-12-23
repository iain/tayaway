// A fingerprint of a scope's state, for divergence detection (SYNC-G-313).
// Must match Sync::Checksum on the server: each object as the JSON it came
// in, keys sorted, strings escaping only quotes and backslashes, numbers as
// String(number) writes them, on a line that starts with its type and id;
// SHA-256 over the lines, sorted, joined by newlines, as lowercase hex.
// backend/spec/fixtures/sync_checksum.json holds the cases both sides check.
type Identified = { objectType: string; id: string }

export async function checksumOf(objects: Identified[]): Promise<string> {
  const lines = objects.map(
    (object) => `${object.objectType}:${object.id}\t${canonical(object)}`
  )
  lines.sort()
  return sha256Hex(lines.join('\n'))
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

// The same text for the same JSON data, whatever order its keys are in
export function canonical(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null'
  } else if (typeof value === 'string') {
    return quoted(value)
  } else if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`
  } else if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    // As in JSON, which leaves such keys out
    const pairs = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${quoted(key)}:${canonical(record[key])}`)
    return `{${pairs.join(',')}}`
  } else {
    return String(value)
  }
}

function quoted(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}
