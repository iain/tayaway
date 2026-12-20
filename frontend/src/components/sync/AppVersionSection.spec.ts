import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const { updateReady, applyPendingUpdate, checkForUpdate } = await vi.hoisted(
  async () => {
    const { ref } = await import('vue')
    return {
      updateReady: ref(false),
      applyPendingUpdate: vi.fn(),
      checkForUpdate: vi.fn(),
    }
  }
)

vi.mock('@/api/autoUpdate', () => ({ updateReady, applyPendingUpdate }))
vi.mock('@/api/swUpdate', () => ({ checkForUpdate }))
vi.mock('@/api/appVersion', () => ({ appVersion: () => 'B3f9a2c1' }))

import AppVersionSection from './AppVersionSection.vue'

describe('AppVersionSection', () => {
  beforeEach(() => {
    updateReady.value = false
    vi.clearAllMocks()
  })

  it('names the version this device runs', () => {
    expect(mount(AppVersionSection).text()).toContain('Version B3f9a2c1')
  })

  it('offers a waiting update, landing back on the same page', async () => {
    updateReady.value = true
    window.history.replaceState(null, '', '/tasks?workspace=w#list')
    const wrapper = mount(AppVersionSection)

    expect(wrapper.text()).toContain('A new version is ready')
    await wrapper.get('[data-testid="update-now"]').trigger('click')

    expect(applyPendingUpdate).toHaveBeenCalledWith('/tasks?workspace=w#list')
  })

  it.each([
    ['found', 'Downloading the new version…'],
    ['none', 'This is the newest version.'],
    ['failed', "Couldn't check for updates. Try again when you're online."],
  ])('says what checking found: %s', async (found, words) => {
    checkForUpdate.mockResolvedValue(found)
    const wrapper = mount(AppVersionSection)

    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain(words)
  })

  it('offers the update once the one it found has downloaded', async () => {
    checkForUpdate.mockResolvedValue('found')
    const wrapper = mount(AppVersionSection)
    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')
    await flushPromises()

    updateReady.value = true
    await flushPromises()

    expect(wrapper.text()).toContain('A new version is ready')
    expect(wrapper.text()).not.toContain('Downloading')
  })
})
