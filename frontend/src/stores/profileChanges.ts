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

// What others see of the user too, on their member. The rest is private.
const SHARED_FIELDS = [
  'name',
  'phoneNumber',
  'birthday',
  'locationName',
  'latitude',
  'longitude',
] as const

function sharedFields(source: ProfileFields | PoolMember): ProfileFields {
  const shared: Record<string, unknown> = {}
  for (const field of SHARED_FIELDS) {
    if (source[field] !== undefined) {
      shared[field] = source[field]
    }
  }
  return shared
}

export function withMember(
  user: AuthUser,
  member: PoolMember | undefined
): AuthUser {
  if (member) {
    return { ...user, ...sharedFields(member) }
  } else {
    return user
  }
}

export function memberFields(sent: ProfileFields): Partial<PoolMember> {
  return sharedFields(savedFields(sent))
}

// The server can have stored something else than what was sent, which shows on
// the member it answers with. Not used for the other fields: the answer to a
// repeat is the first one, and those can have changed since.
export function acceptedProfile(
  { path, body }: SentChange,
  answer: PoolApiResponse | null
): AcceptedProfile {
  const userId = path.slice(PATH_PREFIX.length)
  const sent = savedFields(body as ProfileFields)
  const member = answer?.objects.find(
    (object) => object.objectType === 'member' && object.userId === userId
  )
  const stored = Object.entries(member ?? {}).filter(([field]) => field in sent)
  return { userId, fields: { ...sent, ...Object.fromEntries(stored) } }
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
