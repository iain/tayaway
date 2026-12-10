// Starts the backend the simulation runs against, unless one is already
// listening on its port, and stops it afterwards.
import { spawn, execFileSync } from 'node:child_process'

export const SIM_SERVER = 'http://localhost:9294'
const STARTUP_TIMEOUT_MS = 120_000

async function healthy(): Promise<boolean> {
  try {
    const response = await fetch(`${SIM_SERVER}/health`)
    return response.ok
  } catch {
    return false
  }
}

export default async function setup(): Promise<(() => void) | undefined> {
  if (await healthy()) {
    return undefined
  }
  execFileSync('mise', ['run', '//backend:db:setup-sim'], { stdio: 'ignore' })
  const server = spawn('mise', ['run', '//backend:dev:sim'], {
    stdio: 'ignore',
    detached: true,
  })
  const deadline = Date.now() + STARTUP_TIMEOUT_MS
  while (!(await healthy())) {
    if (Date.now() > deadline) {
      process.kill(-server.pid!, 'SIGTERM')
      throw new Error(`The simulation backend didn't start on ${SIM_SERVER}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return () => {
    process.kill(-server.pid!, 'SIGTERM')
  }
}
