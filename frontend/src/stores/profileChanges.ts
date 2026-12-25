import type { StoredCommand } from '@/api/commandDb'
import type { AuthUser } from '@/types'
import type { PoolApiResponse, PoolMember } from '@/types/pool'

export type ProfileFields = Partial<Omit<AuthUser, 'id' | 'email'>>

export type SentChange = Pick<StoredCommand, 'method' | 'path' | 'body'>

// What the server has of a user's details since it accepted a change to them
export interface AcceptedProfile {
  userId: string
  fields: ProfileFields
}

const PATH_PREFIX = '/users/'

/** Mask an IBAN for display: "NL02 •••• •••• 5678" */
function maskIban(iban: string): string {
  if (iban.length <= 8) return iban
  const middle = Math.floor((iban.length - 8) / 4)
  return `${iban.slice(0, 4)} ${'•••• '.repeat(middle)}${iban.slice(-4)}`
}

export function profilePath(userId: string): string {
  return `${PATH_PREFIX}${userId}`
}

export function isProfileChange({ method, path }: SentChange): boolean {
  return method === 'PUT' && path.startsWith(PATH_PREFIX)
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

// The user with those of the waiting changes that are about their own details
export function withProfileChanges(
  user: AuthUser,
  changes: SentChange[]
): AuthUser {
  let changed = user
  for (const change of changes) {
    if (isProfileChange(change) && change.path === profilePath(user.id)) {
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

// The answer has what others see of the user, as the server stored it. The
// rest is only known from what was sent. An answer to a repeat has nothing.
export function acceptedProfile(
  { path, body }: SentChange,
  answer: PoolApiResponse | null
): AcceptedProfile {
  const userId = path.slice(PATH_PREFIX.length)
  const fields = savedFields(body as ProfileFields)
  for (const object of answer?.objects ?? []) {
    if (object.objectType === 'member' && object.userId === userId) {
      fields.name = object.name
      fields.phoneNumber = object.phoneNumber
      fields.birthday = object.birthday
      fields.locationName = object.locationName
      fields.latitude = object.latitude
      fields.longitude = object.longitude
    }
  }
  return { userId, fields }
}

export function withAcceptedProfiles(
  user: AuthUser,
  accepted: AcceptedProfile[]
): AuthUser {
  let changed = user
  for (const { userId, fields } of accepted) {
    if (userId === user.id) {
      changed = { ...changed, ...fields }
    }
  }
  return changed
}
