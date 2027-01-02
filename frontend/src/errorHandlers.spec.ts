import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'
import { createApp, defineComponent, type App, type Component } from 'vue'
import HomePage from '@/pages/HomePage.vue'
import { installErrorHandlers } from './errorHandlers'

const boom = new Error('boom')

function failInSetup(): never {
  throw boom
}

function startApp(component: Component, props = {}): App {
  const app = createApp(component, props)
  installErrorHandlers(app)
  app.mount(document.createElement('div'))
  return app
}

describe('installErrorHandlers', () => {
  let listen: MockInstance<typeof window.addEventListener>

  beforeEach(() => {
    listen = vi.spyOn(window, 'addEventListener')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    for (const [type, listener] of listen.mock.calls) {
      window.removeEventListener(type, listener)
    }
    vi.restoreAllMocks()
  })

  it('logs an error in a component with its name and props', () => {
    const component = defineComponent({
      name: 'MyComponent',
      props: { eventId: { type: String, required: true } },
      setup: failInSetup,
    })

    startApp(component, { eventId: 'evt-1' })

    expect(console.error).toHaveBeenCalledWith(
      '[Vue error]',
      {
        info: expect.any(String),
        componentName: 'MyComponent',
        props: { eventId: 'evt-1' },
      },
      boom
    )
  })

  it('names a component after its file when it has no other name', () => {
    // Fails because there is no Pinia
    startApp(HomePage)

    expect(console.error).toHaveBeenCalledWith(
      '[Vue error]',
      expect.objectContaining({ componentName: 'HomePage' }),
      expect.any(Error)
    )
  })

  it('calls a component without a name anonymous', () => {
    startApp({ setup: failInSetup })

    expect(console.error).toHaveBeenCalledWith(
      '[Vue error]',
      { info: expect.any(String), componentName: 'anonymous', props: {} },
      boom
    )
  })

  it('logs an error outside any component', () => {
    const app = startApp({ render: () => null })

    app.config.errorHandler!(boom, null, 'app error')

    expect(console.error).toHaveBeenCalledWith(
      '[Vue error]',
      { info: 'app error', componentName: 'anonymous', props: {} },
      boom
    )
  })

  it('logs the reason of a promise nobody handled', () => {
    startApp({ render: () => null })

    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: boom })
    )

    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      '[Unhandled rejection]',
      boom
    )
  })
})
