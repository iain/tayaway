// Which build of the app this page runs: the content hash Vite puts in the
// entry file's name. It changes exactly when the app's code does, unlike the
// server's commit, which also moves on deploys that leave the app alone.

const ENTRY = /\/assets\/index-([\w-]+)\.js$/

export function versionFrom(entrySrc: string | null): string {
  const match = entrySrc ? ENTRY.exec(entrySrc) : null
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
