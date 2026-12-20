// Which build of the app this page runs: the content hash Vite puts in the
// entry script's name. It moves with the app's code, but not with a change
// only to styles or to files in public/: an update that only restyles keeps
// the version it had. Unlike the server's commit, it stays put through
// deploys that leave the app alone.

const ENTRY = /\/assets\/index-([\w-]+)\.js$/

export function versionFrom(entrySrc: string | null): string {
  const match = ENTRY.exec(entrySrc ?? '')
  if (match) {
    return match[1]!
  } else {
    return 'development'
  }
}

export function appVersion(): string {
  const entry = document.querySelector<HTMLScriptElement>(
    'script[type="module"][src]'
  )
  return versionFrom(entry?.getAttribute('src') ?? null)
}
