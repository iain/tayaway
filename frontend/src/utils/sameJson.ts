import { canonical } from '@/api/checksum'

// Whether two JSON values mean the same, whatever order their keys are in: the
// database returns them in its own. A missing value is the same as null.
export function sameJson(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b)
}
