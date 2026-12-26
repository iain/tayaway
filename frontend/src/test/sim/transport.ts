// Stands between one simulated client and the real server. Requests and
// socket messages from the client reach the server at once; what comes back
// (a response, a socket opening, a server message, a socket closing) is held
// until the history delivers or drops it. The client only sees what is
// delivered, so the history decides what it observes, whatever the
// server's timing.
//
// HTTP responses may be delivered in any order, as separate requests can
// be. A socket's events arrive in order, and a socket loses messages only
// by breaking: dropping its next event closes it.
import { cookiesOf, SIM_SERVER } from './server'
import { lastStorageWork, realFetch, RealWebSocket, within } from './setup'
import type { Device } from './setup'

export type Delivery = {
  label: string
  deliver: () => void
  drop: () => void
}

// Real time with nothing new from the server before the transport counts as
// quiet: the push a write causes follows its response by a few milliseconds
const QUIET_MS = 40
// Longest the transport waits for the server to greet a new connection, the
// answer to a pull, or the push a write that bypassed it causes, before
// calling it quiet anyway
const ANSWER_MS = 3_000

const NEVER = new Promise<never>(() => {})

// SIM_DEBUG=1 logs every arrival and delivery
// A sync message in a line: where it goes and what it carries, by object
function describeMessage(data: string, sync: boolean): string {
  if (!sync || !process.env.SIM_DEBUG) {
    return data.slice(0, 60)
  }
  const message = JSON.parse(data) as {
    scope: string
    reset: boolean
    complete?: boolean
    confirmedUpTo?: number
    objects: {
      objectType: string
      id: string
      updatedAt: string
      permissions?: unknown
    }[]
    deleted: { id: string }[]
  }
  const objects = message.objects.map(
    (object) =>
      `${object.objectType}:${object.id.slice(0, 4)}@${object.updatedAt.slice(11)}${object.permissions ? '+p' : ''}`
  )
  return `sync ${message.scope.slice(0, 14)} reset=${message.reset} complete=${message.complete ?? true} upTo=${message.confirmedUpTo ?? '-'} [${objects.join(' ')}] deleted=${message.deleted.length}`
}

export function debug(line: string): void {
  if (process.env.SIM_DEBUG) {
    process.stderr.write(`[sim] ${line}\n`)
  }
}

export type SentReport = { kind: string }

// SYNC-G-111: every mutation whose success reached the app, and every one
// sent again after that. A crash can strike between the answer and the
// queue forgetting the command, so a success counts once the app that got
// it has gone quiet.
export class MutationLedger {
  private delivered = new Set<string>()
  private settled = new Set<string>()
  readonly resent: string[] = []

  sent(mutation: string): void {
    if (this.settled.has(mutation)) {
      this.resent.push(mutation)
    }
  }

  answered(mutation: string, status: number): void {
    if (status >= 200 && status < 300) {
      this.delivered.add(mutation)
    }
  }

  // The app died before going quiet: the successes it got may never have
  // reached its queue
  dropUnsettled(): void {
    this.delivered.clear()
  }

  settle(): void {
    for (const mutation of this.delivered) {
      this.settled.add(mutation)
    }
    this.delivered.clear()
  }
}

export function mutationKey(clientId: string, mutationId: number): string {
  return `${clientId}#${mutationId}`
}

export class Transport {
  private cookie: string
  private responses: Delivery[] = []
  private sockets: SimSocket[] = []
  private inFlight = 0
  private pushExpectedAt = 0
  private lastArrival = Date.now()
  private dead = false
  private writesBlocked: boolean
  private reports: SentReport[]
  private ledger: MutationLedger
  // The start of the app this transport serves; deliveries run as it
  device?: Device
  // How many requests carrying a mutation number this start sent
  mutationsSent = 0

  // With writes blocked, every request that isn't a GET fails before it
  // reaches the server, so the server's state can't change. The sync
  // reports the server accepts go into `reports`.
  constructor(
    cookie: string,
    {
      blockWrites = false,
      reports = [] as SentReport[],
      ledger = new MutationLedger(),
    } = {}
  ) {
    this.cookie = cookie
    this.writesBlocked = blockWrites
    this.reports = reports
    this.ledger = ledger
  }

  // Everything the history can deliver or drop now: every held response and
  // the next event of every socket
  get pending(): Delivery[] {
    const socketHeads = this.sockets.flatMap((socket) => socket.head ?? [])
    return [...this.responses, ...socketHeads]
  }

  // Every sync message but a reset that an open socket has delivered, to
  // deliver again, as a server that sends a change twice, or late, would
  get replayable(): Delivery[] {
    return this.sockets.flatMap((socket) => socket.replayable)
  }

  // Stops all traffic for good, as a crash or reload does: nothing more is
  // delivered and nothing sent arrives
  kill(): void {
    this.dead = true
    this.ledger.dropUnsettled()
    for (const socket of this.sockets) {
      socket.abandon()
    }
  }

  // Breaks every open socket, as losing the network does
  breakSockets(): void {
    for (const socket of this.sockets) {
      socket.breakConnection()
    }
  }

  // Waits until no request is in flight and neither has anything arrived
  // nor has the app worked on its storage for a while. Always yields at
  // least once, so the client's own IndexedDB and timer work gets to run
  // between deliveries
  async quiet(): Promise<void> {
    do {
      await new Promise((resolve) => setTimeout(resolve, 5))
    } while (
      this.inFlight > 0 ||
      this.awaitingGreeting() ||
      this.awaitingPull() ||
      this.awaitingPush() ||
      Date.now() - this.lastActivity() < QUIET_MS
    )
    if (!this.dead) {
      this.ledger.settle()
    }
  }

  private lastActivity(): number {
    if (this.device) {
      return Math.max(this.lastArrival, lastStorageWork(this.device))
    } else {
      return this.lastArrival
    }
  }

  // A request or a socket connecting: the server's answer is on its way
  begin(): void {
    this.inFlight += 1
  }

  end(): void {
    this.inFlight -= 1
  }

  synced(): void {
    this.pushExpectedAt = 0
  }

  // A write made past this transport, by another device: its push is on
  // its way to any socket that is open
  expectPush(): void {
    if (this.sockets.some((socket) => socket.open)) {
      this.pushExpectedAt = Date.now()
    }
  }

  private awaitingPush(): boolean {
    return Date.now() - this.pushExpectedAt < ANSWER_MS
  }

  private awaitingGreeting(): boolean {
    return this.sockets.some((socket) => socket.awaitingGreeting)
  }

  private awaitingPull(): boolean {
    return this.sockets.some((socket) => socket.awaitingPull)
  }

  // Waits for requests already sent to reach the server and be answered,
  // without delivering anything
  async drained(): Promise<void> {
    while (this.inFlight > 0) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  // Delivers everything, including what deliveries cause, until quiet
  async deliverAll(): Promise<void> {
    await this.quiet()
    while (this.pending.length > 0) {
      this.pending[0].deliver()
      await this.quiet()
    }
  }

  arrived(label = ''): void {
    debug(`arrived ${label}`)
    this.lastArrival = Date.now()
  }

  fetch = async (
    input: RequestInfo | URL,
    init: RequestInit = {}
  ): Promise<Response> => {
    if (this.dead) {
      return NEVER
    }
    const path = String(input instanceof Request ? input.url : input)
    const url = new URL(path, SIM_SERVER)
    if (this.writesBlocked && isWrite(init.method, url.pathname)) {
      throw new TypeError('Failed to fetch')
    }
    const headers = new Headers(init.headers)
    headers.set('Cookie', this.cookie)
    const mutation = mutationOf(headers)
    if (mutation) {
      this.ledger.sent(mutation)
      this.mutationsSent += 1
    }
    this.inFlight += 1
    // A write's push can arrive before its response; under load it can
    // also come well after it. Health reports change no synced data.
    const write =
      isWrite(init.method, url.pathname) &&
      !url.pathname.endsWith('/sync/reports')
    if (write) {
      this.expectPush()
    }
    let answer: { status: number; headers: Headers; body: string } | Error
    try {
      const response = await realFetch(
        `${SIM_SERVER}${url.pathname}${url.search}`,
        { ...init, headers }
      )
      if (write && !response.ok) {
        this.pushExpectedAt = 0
      }
      const cookie = cookiesOf(response)
      if (cookie) {
        this.cookie = cookie
      }
      if (url.pathname.endsWith('/sync/reports') && response.ok) {
        const sent = JSON.parse(String(init.body)) as { reports: SentReport[] }
        this.reports.push(...sent.reports)
      }
      answer = {
        status: response.status,
        headers: response.headers,
        body: await response.text(),
      }
    } catch (error) {
      answer = error as Error
    } finally {
      this.inFlight -= 1
      this.arrived(`${init.method ?? 'GET'} ${url.pathname}`)
    }
    if (this.dead) {
      return NEVER
    }
    return new Promise<Response>((resolve, reject) => {
      const delivery: Delivery = {
        label: `${init.method ?? 'GET'} ${url.pathname}`,
        deliver: () => {
          debug(`deliver ${delivery.label}`)
          this.responses = this.responses.filter((held) => held !== delivery)
          if (answer instanceof Error) {
            reject(answer)
          } else {
            if (mutation && !this.dead) {
              this.ledger.answered(mutation, answer.status)
            }
            resolve(
              new Response(answer.body || null, {
                status: answer.status,
                headers: answer.headers,
              })
            )
          }
        },
        drop: () => {
          this.responses = this.responses.filter((held) => held !== delivery)
          this.within(() => reject(new TypeError('Failed to fetch')))
        },
      }
      this.responses.push(delivery)
    })
  }

  // The class the client constructs as WebSocket
  get WebSocket(): typeof WebSocket {
    return socketClass(this)
  }

  opened(socket: SimSocket): void {
    this.sockets.push(socket)
  }

  within(fn: () => void): void {
    if (this.device) {
      within(this.device, fn)
    } else {
      fn()
    }
  }

  isDead(): boolean {
    return this.dead
  }
}

// A request that changes server state; signing in and socket tickets don't
function isWrite(method = 'GET', path: string): boolean {
  return method !== 'GET' && !path.startsWith('/api/auth/')
}

function mutationOf(headers: Headers): string | null {
  const clientId = headers.get('Sync-Client-ID')
  const mutationId = headers.get('Sync-Mutation-ID')
  if (clientId && mutationId) {
    return mutationKey(clientId, Number(mutationId))
  }
  return null
}

function socketClass(transport: Transport): typeof WebSocket {
  const Socket = class extends SimSocket {
    constructor(url: string | URL) {
      super(transport, String(url))
      transport.opened(this)
    }
  }
  return Socket as unknown as typeof WebSocket
}

export class SimSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3

  readyState = SimSocket.CONNECTING
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null

  private transport: Transport
  private real: WebSocket
  private events: Delivery[] = []
  private delivered: Delivery[] = []
  private closed = false
  private openedAt = 0
  private greeted = false
  private pullsUnanswered = 0
  private lastPull = 0

  constructor(transport: Transport, url: string) {
    this.transport = transport
    const target = new URL(url)
    this.real = new RealWebSocket(
      `${SIM_SERVER.replace('http', 'ws')}${target.pathname}${target.search}`
    )
    let connecting = true
    transport.begin()
    const connected = () => {
      if (connecting) {
        connecting = false
        transport.end()
      }
    }
    this.real.addEventListener('open', connected)
    this.real.addEventListener('close', connected)
    this.real.onopen = () => {
      this.openedAt = Date.now()
      this.hold('open', () => {
        this.readyState = SimSocket.OPEN
        this.onopen?.(new Event('open'))
      })
    }
    // Errors are followed by a close, which is what the client sees
    this.real.onerror = () => {}
    this.real.onmessage = (event: MessageEvent) => {
      this.greeted = true
      const data = String(event.data)
      const sync = data.startsWith('{"type":"sync"')
      // A first load answers its pull in two parts; only the last answers it
      if (
        sync &&
        (JSON.parse(data) as { complete?: boolean }).complete !== false
      ) {
        this.pullsUnanswered = Math.max(0, this.pullsUnanswered - 1)
        this.transport.synced()
      }
      const label = `message ${describeMessage(data, sync)}`
      // Browsers drop a message that arrives once the page closed the socket
      const dispatch = () => {
        if (this.readyState === SimSocket.OPEN) {
          this.onmessage?.(new MessageEvent('message', { data }))
        }
      }
      this.hold(label, () => {
        dispatch()
        // A reset answers a pull from a cursor the server can't serve, and
        // this server never sends one again: it sends each connection's
        // messages in order and only once, so a reset can't come late
        if (sync && !data.includes('"reset":true')) {
          this.delivered.push(this.replayOf(label, dispatch))
        }
      })
    }
    this.real.onclose = (event: CloseEvent) => {
      this.hold('close', () => this.deliverClose(event.code, event.reason))
    }
  }

  get open(): boolean {
    return !this.closed && this.real.readyState === RealWebSocket.OPEN
  }

  // The app pulls only once the server has greeted it, so until then
  // nothing else tells that more is coming
  get awaitingGreeting(): boolean {
    return this.open && !this.greeted && Date.now() - this.openedAt < ANSWER_MS
  }

  // A lost connection never answers its pulls, though the app may not know
  // yet that it is lost
  get awaitingPull(): boolean {
    return (
      this.open &&
      this.pullsUnanswered > 0 &&
      Date.now() - this.lastPull < ANSWER_MS
    )
  }

  get replayable(): Delivery[] {
    if (this.readyState === SimSocket.OPEN) {
      return this.delivered
    }
    return []
  }

  private replayOf(label: string, dispatch: () => void): Delivery {
    return {
      label: `socket replay ${label}`,
      deliver: () => {
        debug(`replay socket ${label}`)
        this.transport.within(dispatch)
      },
      drop: () => {},
    }
  }

  get head(): Delivery | undefined {
    return this.events[0]
  }

  send(data: string): void {
    if (this.readyState !== SimSocket.OPEN) {
      throw new DOMException('WebSocket is not open', 'InvalidStateError')
    }
    if (!this.transport.isDead()) {
      if (data.includes('"type":"pull"')) {
        this.pullsUnanswered += 1
        this.lastPull = Date.now()
      }
      this.real.send(data)
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === SimSocket.CLOSED) {
      return
    }
    this.readyState = SimSocket.CLOSING
    this.real.close(code, reason)
  }

  breakConnection(): void {
    if (this.closed) {
      return
    }
    this.events = []
    this.real.onmessage = null
    this.real.onclose = null
    this.real.close()
    this.hold('close (network lost)', () => this.deliverClose(1006, ''))
  }

  abandon(): void {
    this.events = []
    this.closed = true
    this.real.onopen = null
    this.real.onmessage = null
    this.real.onclose = null
    this.real.close()
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  private deliverClose(code: number, reason: string): void {
    this.closed = true
    this.readyState = SimSocket.CLOSED
    this.onclose?.(
      new CloseEvent('close', { code, reason, wasClean: code === 1000 })
    )
  }

  private hold(label: string, deliver: () => void): void {
    if (this.closed || this.transport.isDead()) {
      return
    }
    const delivery: Delivery = {
      label: `socket ${label}`,
      deliver: () => {
        debug(`deliver socket ${label}`)
        this.events.shift()
        this.transport.within(deliver)
      },
      drop: () => this.transport.within(() => this.breakConnection()),
    }
    this.events.push(delivery)
    this.transport.arrived(`socket ${label}`)
  }
}
