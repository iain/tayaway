import { createApp } from 'vue'
import { createPinia } from 'pinia'
import '@fontsource-variable/inter'
import App from './App.vue'
import { installErrorHandlers } from './errorHandlers'
import router from './router'
import { installEventAddress } from './router/eventAddress'
import { installWorkspaceAddress } from './router/workspaceAddress'
import { useEventLinkStore } from './stores/eventLink'
import { useWorkspaceStore } from './stores/workspace'
import './style.css'

const app = createApp(App)

installErrorHandlers(app)
app.use(createPinia())
installWorkspaceAddress(router, useWorkspaceStore())
installEventAddress(router, useEventLinkStore())
app.use(router)
app.mount('#app')

import { registerServiceWorker } from './registerSW'
registerServiceWorker()
