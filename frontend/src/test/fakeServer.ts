import { vi } from 'vitest'
import type { PoolObject } from '@/types/pool'
import { untilQuiet } from './untilQuiet'

type Change = { object?: PoolObject; deleted?: PoolObject }

// Keeps the changes to each scope and answers pulls as the real server does.
// A cursor is the number of changes it includes.
export class FakeServer {
  private log = new Map<string, Change[]>()
  private socket: WebSocket | null = null
  private followed = new Set<string>()
  readonly pulls: { scope: string; cursor: string | null }[] = []
  // Scopes a checksum was asked for
  readonly verified: string[] = []
  workspaceIds = ['ws-a', 'ws-b']
  // Whether clients can reach it
  online = true
  // Answers wait here while held
  held: (() => void)[] | null = null

  // Every socket the app opens connects to this server. The app is the only
  // tab: over a channel, the stores of an earlier start would still answer as
  // if they were another one.
  install(): void {
    vi.stubGlobal('BroadcastChannel', undefined)
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const server = this
    vi.stubGlobal(
      'WebSocket',
      class {
        static OPEN = 1
        readyState = 1
        onmessage = null
        constructor() {
          setTimeout(() => {
            if (server.online) server.connect(this as unknown as WebSocket)
          })
        }
        send(raw: string) {
          if (server.online) server.receive(raw)
        }
        close() {}
      }
    )
  }

  // As when the connection is lost without the client knowing yet
  stopAnswering(): void {
    this.held = []
  }

  release(): void {
    const answers = this.held ?? []
    this.held = null
    answers.forEach((answer) => answer())
  }

  reconnect(): void {
    this.connect(this.socket!)
  }

  put(scope: string, object: PoolObject): void {
    this.change(scope, { object })
  }

  remove(scope: string, deleted: PoolObject): void {
    this.change(scope, { deleted })
  }

  connect(socket: WebSocket): void {
    this.socket = socket
    this.followed.clear()
    this.say({
      type: 'authenticated',
      userId: 'user-1',
      workspaceIds: this.workspaceIds,
    })
  }

  receive(raw: string): void {
    const message = JSON.parse(raw)
    if (message.type === 'pull') {
      this.pulls.push({ scope: message.scope, cursor: message.cursor })
      if (message.verify) this.verified.push(message.scope)
      this.followed.add(message.scope)
      this.answer(message.scope, message.cursor, message.requestId)
    } else if (message.type === 'unfollow') {
      this.followed.delete(message.scope)
    }
  }

  private change(scope: string, change: Change): void {
    const changes = this.log.get(scope) ?? []
    const before = String(changes.length)
    this.log.set(scope, [...changes, change])
    if (this.followed.has(scope)) {
      this.answer(scope, before)
    }
  }

  private answer(
    scope: string,
    cursor: string | null,
    requestId?: string
  ): void {
    const changes = this.log.get(scope) ?? []
    const news = changes.slice(Number(cursor ?? 0))
    const latest = new Map<string, Change>()
    for (const change of news) {
      latest.set((change.object ?? change.deleted)!.id, change)
    }
    const message = {
      type: 'sync',
      scope,
      from: cursor,
      to: String(changes.length),
      requestId,
      reset: cursor === null,
      syncedAt: new Date().toISOString(),
      objects: [...latest.values()].flatMap((c) => c.object ?? []),
      deleted:
        cursor === null
          ? []
          : [...latest.values()].flatMap((c) => c.deleted ?? []),
    }
    if (this.held) {
      this.held.push(() => this.say(message))
    } else {
      this.say(message)
    }
  }

  // A message from outside the log, such as one part of a first load
  send(message: object): void {
    this.say({ type: 'sync', objects: [], deleted: [], ...message })
  }

  private say(message: object): void {
    const data = JSON.stringify(message)
    this.socket?.onmessage?.({ data } as MessageEvent)
  }
}

// Leaving the app stores what is buffered
export async function leaveApp(): Promise<void> {
  const visible = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockReturnValue('hidden')
  window.dispatchEvent(new Event('pagehide'))
  visible.mockRestore()
  await untilQuiet()
}
