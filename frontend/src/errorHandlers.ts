import type { App } from 'vue'

export function installErrorHandlers(app: App): void {
  app.config.errorHandler = (err, instance, info) => {
    const componentName = instance?.$options?.name ?? 'anonymous'
    const props = instance?.$props ?? {}
    console.error('[Vue error]', { info, componentName, props }, err)
  }

  window.addEventListener('unhandledrejection', (event) => {
    console.error('[Unhandled rejection]', event.reason)
  })
}
