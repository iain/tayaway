// Who shares an expense, each person once. When two people add the same
// person at once, both rows show until the server confirmed the user's own,
// which is last and is the one the server keeps.
export function peopleOn<P extends { userId: string }>(
  participantIds: string[] | undefined,
  resolve: (id: string) => P | undefined
): P[] {
  const byUserId = new Map<string, P>()
  for (const id of participantIds ?? []) {
    const participant = resolve(id)
    if (participant) {
      byUserId.set(participant.userId, participant)
    }
  }
  return [...byUserId.values()]
}
