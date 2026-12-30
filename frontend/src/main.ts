import { createApp } from 'vue'
import { createPinia } from 'pinia'
import '@fontsource-variable/commissioner'
import App from './App.vue'
import router from './router'
import { installEventAddress } from './router/eventAddress'
import { installWorkspaceAddress } from './router/workspaceAddress'
import { useEventLinkStore } from './stores/eventLink'
import { useWorkspaceStore } from './stores/workspace'
import './style.css'

const app = createApp(App)

app.config.errorHandler = (err, instance, info) => {
  const componentName = instance?.$options?.name ?? 'anonymous'
  const props = instance?.$props ?? {}
  console.error('[Vue error]', { info, componentName, props }, err)
}

window.addEventListener('unhandledrejection', (event) => {
  console.error('[Unhandled rejection]', event.reason)
})

app.use(createPinia())
installWorkspaceAddress(router, useWorkspaceStore())
installEventAddress(router, useEventLinkStore())
app.use(router)
app.mount('#app')

import { registerServiceWorker } from './registerSW'
registerServiceWorker()
