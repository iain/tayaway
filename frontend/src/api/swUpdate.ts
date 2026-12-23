/**
 * Asks the server whether a newer version of the app is out, now rather
 * than at the hourly or on-focus check. The WebSocket store calls it when
 * the server reports a new deploy. A new version then downloads, and
 * autoUpdate.ts applies it at a quiet moment, or straight away from the sync
 * status screen.
 *
 * Kept in its own module so callers (like the WebSocket store) can import
 * it statically without pulling in the `virtual:pwa-register` Vite-virtual
 * module from registerSW.ts, which would break unit tests that don't have
 * the PWA plugin in scope.
 */
export async function checkForServiceWorkerUpdate(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    if (registration) await registration.update()
  } catch (err) {
    console.warn('SW update check failed:', err)
  }
}

export type UpdateCheck =
  'downloaded' | 'download-failed' | 'none' | 'failed' | 'unsupported'

/**
 * Asks the server for a newer version now, for "Check for updates", and
 * follows a new one until it has downloaded. Once it has, onNeedRefresh
 * offers it (autoUpdate.ts's updateReady). Never throws: every way it can
 * end is an outcome to show.
 */
export async function checkForUpdate(
  onDownloading: () => void = () => {}
): Promise<UpdateCheck> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration()
    if (registration) {
      await registration.update()
      return await downloadOutcome(registration, onDownloading)
    } else {
      return 'unsupported'
    }
  } catch {
    return 'failed'
  }
}

function downloadOutcome(
  registration: ServiceWorkerRegistration,
  onDownloading: () => void
): Promise<UpdateCheck> | UpdateCheck {
  if (registration.waiting) {
    return 'downloaded'
  } else if (registration.installing) {
    onDownloading()
    return installed(registration.installing)
  } else {
    return 'none'
  }
}

/**
 * Tells about every new version once it has downloaded. Workbox alone isn't
 * enough: on a page open for over a minute it stops listening after the
 * first version it sees, so when that download fails, it misses the next.
 */
export function onUpdateDownloaded(
  registration: ServiceWorkerRegistration,
  callback: () => void
): void {
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing
    // Without an active worker this is the app's first install
    if (worker && registration.active) {
      void installed(worker).then((outcome) => {
        if (outcome === 'downloaded') {
          callback()
        }
      })
    }
  })
}

// A new version's worker ends its install installed, or redundant when the
// download failed
function installed(worker: ServiceWorker): Promise<UpdateCheck> {
  return new Promise((resolve) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'redundant') {
        resolve('download-failed')
      } else if (worker.state !== 'installing') {
        resolve('downloaded')
      }
    })
  })
}
