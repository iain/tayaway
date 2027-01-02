import type { App } from 'vue'

export function installErrorHandlers(app: App): void {
  app.config.errorHandler = (err, instance, info) => {
    const options = instance?.$options
    // The compiler names a <script setup> component after its file, in __name
    const componentName = options?.name ?? options?.__name ?? 'anonymous'
    const props = instance?.$props ?? {}
    console.error('[Vue error]', { info, componentName, props }, err)
  }

  window.addEventListener('unhandledrejection', (event) => {
    console.error('[Unhandled rejection]', event.reason)
  })
}
