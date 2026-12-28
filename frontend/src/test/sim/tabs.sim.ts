// Generated histories of one user's tabs in one browser, against the real
// server. The tabs share the browser's storage and its command queue, and
// each edits task lists while its own connection delivers, drops and
// breaks, and it closes and opens again at any point. One tab, elected
// with a Web Lock, sends every tab's commands (SYNC-G-901). Every browser
// the build targets has Web Locks, so the histories don't cover the
// lock-free fallback (see tabCoordinator.ts).
import { describe, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { Scope } from '@/api/scope'
import { Browser } from './browser'
import { SimClient } from './client'
import { debug } from './transport'
import { forceReset, scopeState, signUp } from './server'
import { byKey, idOfCreate, listsIn, simRun } from './helpers'
import { heal, run, stepArb, type Model } from './manyClients'
import type { Step } from './manyClients'

const SIM = simRun(30_000)
const TABS = 3

// The tabs whose code is still running, as far as the user can tell
function open(tabs: SimClient[]): SimClient[] {
  return tabs.filter((tab) => !tab.struck)
}

function senders(tabs: SimClient[]): number {
  return open(tabs).filter((tab) => tab.app.tabs().isSender()).length
}

// Open tabs that sent a change without being the sender
function sentAside(tabs: SimClient[]): number[] {
  return open(tabs)
    .filter((tab) => !tab.app.tabs().isSender())
    .map((tab) => tab.transport.mutationsSent)
    .filter((sent) => sent > 0)
}

// A step, and whether every tab then has to load everything again
type TabStep = { step: Step; reset: boolean }

const tabStepArb: fc.Arbitrary<TabStep> = fc.record({
  step: stepArb(TABS),
  reset: fc.constantFrom(false, false, false, false, false, true),
})

async function checkHistory(
  webLocks: boolean,
  steps: TabStep[]
): Promise<void> {
  const { user, workspaceId } = await signUp()
  const scope = Scope.workspace(workspaceId)
  const browser = new Browser({ webLocks })
  const tabs: SimClient[] = []
  for (let i = 0; i < TABS; i += 1) {
    tabs.push(await SimClient.start(user, { browser }))
  }
  const model: Model = {
    created: new Set(),
    names: new Map(),
    deleted: new Set(),
  }

  for (const { step, reset } of steps) {
    debug(`step ${JSON.stringify(step)}, reset ${reset}`)
    await run(tabs, model, workspaceId, step)
    if (reset) {
      await forceReset(user)
    }
    // Never two tabs sending at once, or one could overtake the other's
    // mutation number
    if (webLocks) {
      expect(senders(tabs)).toBeLessThanOrEqual(1)
      expect(sentAside(tabs)).toEqual([])
    }
  }
  debug('phase: heal')
  await heal(tabs, scope)
  if (webLocks) {
    expect(senders(tabs)).toBe(1)
  }

  // Every tab's changes were sent, each once, and only an edit of a list
  // another tab deleted was refused
  expect(await tabs[0].storedCommands()).toEqual([])
  expect(browser.ledger.resent).toEqual([])
  for (const tab of tabs) {
    expect(tab.app.commandQueue.pendingCount).toBe(0)
    expect(
      tab.app.commandQueue.rejections.filter(
        (rejection) =>
          ![...model.deleted].some((id) => rejection.path.endsWith(id))
      )
    ).toEqual([])
  }
  // Every list any tab created is on the server unless one deleted it,
  // with a name one of them gave it
  const server = await scopeState(user, scope)
  const serverLists = listsIn(server, workspaceId)
  expect(serverLists.map((list) => list.id).sort()).toEqual(
    [...model.created].filter((id) => !model.deleted.has(id)).sort()
  )
  for (const list of serverLists) {
    expect([...model.names.get(list.id)!]).toContain(list.name)
  }
  // Every tab holds what the server holds, and shows it
  for (const tab of tabs) {
    expect(byKey(tab.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
    expect(byKey(listsIn(tab.localState(), workspaceId))).toEqual(
      byKey(serverLists)
    )
  }
  // So does a tab that starts from what they left in the cache
  await cacheWritten()
  const next = await SimClient.start(user, { browser })
  await next.untilCaughtUp(workspaceId)
  expect(byKey(next.app.pool.serverObjectsIn(scope))).toEqual(byKey(server))
}

describe('tabs of one browser against the real server', () => {
  it(
    "[SYNC-G-901 property] sends every tab's changes once, from one tab at a time, and shows them in every tab, whenever tabs close and whatever each tab's network did",
    async () => {
      await fc.assert(
        fc.property(fc.array(tabStepArb, { maxLength: 25 }), (steps) =>
          checkHistory(true, steps)
        ),
        SIM.options
      )
    },
    SIM.testTimeoutMs
  )

  // Each stores what it loaded, and the last one stays
  it('[SYNC-G-319] keep one copy in the cache that a next start goes on from, also when they all loaded the workspace whole', async () => {
    const { user, workspaceId } = await signUp()
    const scope = Scope.workspace(workspaceId)
    const browser = new Browser()
    const tabs = [
      await SimClient.start(user, { browser }),
      await SimClient.start(user, { browser }),
    ]
    await forceReset(user)
    for (const tab of tabs) {
      tab.run(() => tab.app.websocket.pullScope(scope))
      await tab.transport.deliverAll()
    }
    await cacheWritten()

    // Every tab gets each of these, and stores it
    for (const name of ['Tent', 'Stove']) {
      idOfCreate(tabs[0], name)
      await tabs[0].untilSent()
      tabs[1].transport.expectPush()
      await tabs[1].transport.deliverAll()
      await cacheWritten()
      for (const tab of tabs) {
        await tab.transport.deliverAll()
      }
      await cacheWritten()
    }

    const cached = await tabs[0].cached(scope)
    expect(cached.cursor).toEqual(expect.any(String))
    expect(byKey(cached.objects)).toEqual(byKey(await scopeState(user, scope)))
  }, 60_000)
})

// Changes are stored once none came for a while
function cacheWritten(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 1_000))
}
