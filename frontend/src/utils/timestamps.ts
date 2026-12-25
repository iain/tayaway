// The server stamps rows to the microsecond; optimistic and older cached
// stamps have milliseconds. Padding the fraction makes them comparable as
// strings.
function toMicroseconds(timestamp: string): string {
  return timestamp.replace(
    /\.(\d+)Z$/,
    (_, fraction: string) => `.${fraction.padEnd(6, '0')}Z`
  )
}

export function isNewer(a: string, b: string): boolean {
  return toMicroseconds(a) > toMicroseconds(b)
}
