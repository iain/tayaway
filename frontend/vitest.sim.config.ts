import { defineConfig, mergeConfig } from 'vitest/config'
import base from './vitest.config.ts'

// The sync simulation (doc/sync/test-framework.md): the real stores against
// the real backend, which globalSetup starts on port 9294 with its own
// database. Run with `mise run '//frontend:sim'`.
const config = mergeConfig(
  base,
  defineConfig({
    test: {
      // Its transport has to recognise the errors of Node's own fetch
      pool: 'forks',
      setupFiles: ['src/test/sim/setup.ts'],
      globalSetup: ['src/test/sim/globalSetup.ts'],
      testTimeout: 120_000,
      hookTimeout: 120_000,
      // One backend for every file; histories make their own users, but
      // files running at once would contend for its few workers
      fileParallelism: false,
      // The app logs every connect and retry; show it only for failures
      silent: 'passed-only',
      // Each start of a simulated client loads its own pinia, so a crashed
      // start's code can't reach the active pinia of the one replacing it
      server: { deps: { inline: ['pinia'] } },
      // A closed tab's code stops in a browser; the simulation stops it at
      // its next IndexedDB transaction by throwing (see crashPoints.ts),
      // and what that leaves unhandled no page could see
      onUnhandledError(error) {
        return !(
          error.name === 'InvalidStateError' &&
          error.message === 'The tab is gone'
        )
      },
    },
  })
)
// mergeConfig concatenates lists, which would run the unit tests too
config.test.include = ['src/**/*.sim.ts']
export default config
