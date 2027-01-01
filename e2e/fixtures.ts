// Fixtures for the sync scenarios (doc/sync/test-framework.md), named after
// the fault vocabulary. A scenario imports `test` from here instead of from
// @playwright/test; the `impaired` project then runs it under the standing
// impairment profile, set through the `impairment` option.
import { test as base, expect } from '@playwright/test'
import type { APIRequestContext, Browser, BrowserContext, Page, Route, WebSocketRoute } from '@playwright/test'
import { PAGE_LOAD_TIMEOUT, addMemberToWorkspace, getTestSession, getWorkspaceId, newApiContext, setupAuthenticatedPage } from './helpers'

// A network that is slow and loses things, constantly
export type Impairment = {
  // Added to every request and to every WebSocket message, plus up to jitterMs
  latencyMs: number
  jitterMs: number
  // Share of API requests that fail: half before reaching the server, half
  // after it answered, so the client never sees the response
  lossRate: number
  // How often in a row requests with the same method and path can fail.
  // Without it a high lossRate sometimes outlasts any timeout, as the app waits
  // longer after each failure
  maxLossesInARow?: number
  // Share of WebSocket messages after which that direction stalls for stallMs
  stallRate: number
  stallMs: number
}

export const STANDING_PROFILE: Impairment = {
  latencyMs: 150,
  jitterMs: 150,
  lossRate: 0.1,
  stallRate: 0.02,
  stallMs: 3_000,
}

// mulberry32: a small seeded generator, so a run's losses repeat with its seed
function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function seedOf(text: string): number {
  let hash = 2166136261
  for (const character of text) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  }
  return hash >>> 0
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Delivers messages in order, each after the profile's latency, stalling
// now and then
function delayedChannel(profile: Impairment, random: () => number): (send: () => void) => void {
  let previous = Promise.resolve()
  return (send) => {
    previous = previous.then(async () => {
      await sleep(profile.latencyMs + random() * profile.jitterMs)
      send()
      if (random() < profile.stallRate) {
        await sleep(profile.stallMs)
      }
    })
  }
}

// By path: the dev server's source modules live under /src/api/ too
export function isApiRequest(url: URL): boolean {
  return url.pathname.startsWith('/api/')
}

// When a test takes its own handler off a page, Playwright lets go of every
// request that came in through it, also one the impairment holds by then. That
// one got through, and can't be lost any more.
async function lose(route: Route, errorCode: string): Promise<void> {
  try {
    await route.abort(errorCode)
  } catch (error) {
    if (!String(error).includes('Route is already handled')) throw error
  }
}

export async function impair(context: BrowserContext, profile: Impairment, seed: number): Promise<void> {
  const random = generator(seed)
  // route.fetch() sends from outside the browser, past the context's
  // offline switch, so the impairment keeps track of it itself
  let offline = false
  const setOffline = context.setOffline.bind(context)
  context.setOffline = async (value: boolean) => {
    offline = value
    await setOffline(value)
  }
  const maxLosses = profile.maxLossesInARow ?? Infinity
  const lossesInARow = new Map<string, number>()
  await context.route(isApiRequest, async (route: Route) => {
    await sleep(profile.latencyMs + random() * profile.jitterMs)
    const roll = random()
    const request = `${route.request().method()} ${new URL(route.request().url()).pathname}`
    const losses = lossesInARow.get(request) ?? 0
    const lost = roll < profile.lossRate && losses < maxLosses
    if (offline) {
      await lose(route, 'internetdisconnected')
    } else if (lost) {
      lossesInARow.set(request, losses + 1)
      if (roll >= profile.lossRate / 2) {
        await route.fetch().catch(() => undefined)
      }
      await lose(route, 'failed')
    } else {
      lossesInARow.delete(request)
      await route.fallback()
    }
  })
  await context.routeWebSocket((url) => url.pathname === '/ws', (client: WebSocketRoute) => {
    const server = client.connectToServer()
    const toServer = delayedChannel(profile, random)
    const toClient = delayedChannel(profile, random)
    client.onMessage((message) => toServer(() => server.send(message)))
    server.onMessage((message) => toClient(() => client.send(message)))
  })
}

// A member of the shared workspace on a device of their own
export type Member = {
  name: string
  email: string
  userId: string
  context: BrowserContext
  api: APIRequestContext
  // The app as the member has it open now
  page: Page
  // Opens the app at a path, as launching it does
  open(path: string): Promise<Page>
  // Closes the app, keeping what the device stored
  leave(): Promise<void>
  goOffline(): Promise<void>
  goOnline(): Promise<void>
}

type Options = { impairment: Impairment | null }
type Fixtures = {
  // Two members of one workspace, Alice's, each signed in on their own device
  twoClients: { alice: Member; bob: Member; workspaceId: string }
}

async function member(
  browser: Browser,
  api: APIRequestContext,
  token: string,
  userId: string,
  name: string,
  email: string,
  workspaceId: string,
  impairment: Impairment | null,
  seed: number
): Promise<Member> {
  const context = await browser.newContext()
  if (impairment) {
    await impair(context, impairment, seed)
  }
  // Each member has a workspace of their own too; the scenario is in Alice's
  await context.addInitScript((id) => {
    if (!localStorage.getItem('current_workspace_id')) {
      localStorage.setItem('current_workspace_id', id)
    }
  }, workspaceId)
  const page = await context.newPage()
  await setupAuthenticatedPage(page, token)
  const self: Member = {
    name,
    email,
    userId,
    context,
    api,
    page,
    async open(path) {
      if (self.page.isClosed()) {
        self.page = await context.newPage()
      }
      await self.page.goto(path)
      return self.page
    },
    async leave() {
      await self.page.close()
    },
    async goOffline() {
      await context.setOffline(true)
    },
    async goOnline() {
      await context.setOffline(false)
    },
  }
  return self
}

export const test = base.extend<Fixtures & Options>({
  impairment: [null, { option: true }],

  context: async ({ context, impairment }, use, testInfo) => {
    if (impairment) {
      await impair(context, impairment, seedOf(testInfo.testId) + testInfo.retry)
    }
    await use(context)
  },

  twoClients: async ({ browser, playwright, impairment }, use, testInfo) => {
    const suffix = `${testInfo.workerIndex}-${Date.now()}`
    const aliceApi = await newApiContext(playwright)
    const bobApi = await newApiContext(playwright)
    const aliceEmail = `alice-${suffix}@example.com`
    const bobEmail = `bob-${suffix}@example.com`
    const alice = await getTestSession(aliceApi, aliceEmail, 'Alice')
    const bob = await getTestSession(bobApi, bobEmail, 'Bob')
    const workspaceId = await getWorkspaceId(aliceApi)
    await addMemberToWorkspace(aliceApi, workspaceId, bobEmail)

    const seed = seedOf(testInfo.testId) + testInfo.retry
    const clients = {
      alice: await member(browser, aliceApi, alice.token, alice.userId, 'Alice', aliceEmail, workspaceId, impairment, seed),
      bob: await member(browser, bobApi, bob.token, bob.userId, 'Bob', bobEmail, workspaceId, impairment, seed + 1),
      workspaceId,
    }
    await use(clients)
    for (const client of [clients.alice, clients.bob]) {
      await client.context.close()
      await client.api.dispose()
    }
  },
})

export { expect }

// A first load on the standing profile can lose two requests and wait out
// two stalls, about 9 s on top of an ordinary load
export function pageLoadTimeout(): number {
  const { impairment } = test.info().project.use as Partial<Options>
  if (impairment) {
    return PAGE_LOAD_TIMEOUT * 2
  }
  return PAGE_LOAD_TIMEOUT
}
