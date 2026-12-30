// The scope the user is looking at, which the host application owns. The
// engine asks here when it stamps a request, or a queued command whose change
// names no workspace, so a switch while one is in flight can't send its answer
// to the wrong scope, and the engine imports nothing from the host's stores.
//
// For Tayaway the scope is a workspace, registered by stores/workspace.ts.
let source: () => string | null | undefined = () => null

export function provideActiveScopeId(
  next: () => string | null | undefined
): void {
  source = next
}

export function activeScopeId(): string | null {
  return source() ?? null
}
