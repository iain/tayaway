import type { SentChange } from '@/api/syncEvents'
import type { AuthUser } from '@/types'
import type { PoolMember } from '@/types/pool'

export type ProfileFields = Partial<Omit<AuthUser, 'id' | 'email'>>

/** Mask an IBAN for display: "NL02 •••• •••• 5678" */
function maskIban(iban: string): string {
  if (iban.length <= 8) return iban
  const middle = Math.floor((iban.length - 8) / 4)
  return `${iban.slice(0, 4)} ${'•••• '.repeat(middle)}${iban.slice(-4)}`
}

export function profilePath(userId: string): string {
  return `/users/${userId}`
}

export function isProfileChange({ method, path }: SentChange): boolean {
  return method === 'PUT' && path.startsWith('/users/')
}

export function isProfileChangeOf(userId: string, change: SentChange): boolean {
  return isProfileChange(change) && change.path === profilePath(userId)
}

// What the server makes of the fields sent to it: "" clears one
function savedFields(sent: ProfileFields): ProfileFields {
  const saved: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(sent)) {
    if (value === '') {
      saved[field] = null
    } else if (value !== undefined) {
      saved[field] = value
    }
  }
  if (sent.iban) {
    saved.iban = maskIban(sent.iban)
  }
  return saved
}

// The user with those of these changes that are about their own details
export function withProfileChanges(
  user: AuthUser,
  changes: SentChange[]
): AuthUser {
  let changed = user
  for (const change of changes) {
    if (isProfileChangeOf(user.id, change)) {
      changed = { ...changed, ...savedFields(change.body as ProfileFields) }
    }
  }
  return changed
}

// Those of the fields that others see too, on the user as a member
export function memberFields(sent: ProfileFields): Partial<PoolMember> {
  const shared = savedFields(sent)
  delete shared.iban
  delete shared.ibanHolderName
  delete shared.timezone
  return shared
}
