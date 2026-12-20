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

function liveText(wrapper: ReturnType<typeof mount>): string {
  return wrapper.get('[aria-live="polite"]').text()
}

describe('AppVersionSection', () => {
  beforeEach(() => {
    updateReady.value = false
    vi.clearAllMocks()
  })

  it('names the version this device runs', () => {
    expect(mount(AppVersionSection).text()).toContain('Version B3f9a2c1')
  })

  it('offers a waiting update, reloading where the page is', async () => {
    updateReady.value = true
    const wrapper = mount(AppVersionSection)

    expect(liveText(wrapper)).toBe('A new version is ready.')
    await wrapper.get('[data-testid="update-now"]').trigger('click')

    expect(applyPendingUpdate).toHaveBeenCalledWith()
  })

  it('keeps saying it is updating while the new version takes over', async () => {
    updateReady.value = true
    applyPendingUpdate.mockImplementation(() => {
      updateReady.value = false
    })
    const wrapper = mount(AppVersionSection)

    await wrapper.get('[data-testid="update-now"]').trigger('click')

    expect(liveText(wrapper)).toBe('Restarting with the new version…')
    expect(wrapper.get('[data-testid="update-now"]').text()).toContain(
      'Updating…'
    )
  })

  it('says it is checking, without the last check’s outcome', async () => {
    checkForUpdate.mockResolvedValueOnce('failed')
    const wrapper = mount(AppVersionSection)
    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')
    await flushPromises()
    checkForUpdate.mockReturnValueOnce(new Promise(() => {}))

    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')

    expect(liveText(wrapper)).toBe('')
    expect(wrapper.get('[data-testid="check-for-updates"]').text()).toContain(
      'Checking…'
    )
  })

  it('says it is downloading a new version it found', async () => {
    checkForUpdate.mockImplementation((onDownloading: () => void) => {
      onDownloading()
      return new Promise(() => {})
    })
    const wrapper = mount(AppVersionSection)

    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')

    expect(liveText(wrapper)).toBe('Downloading the new version…')
  })

  it.each([
    ['none', 'This is the newest version.'],
    ['failed', "Couldn't check for updates. Try again when you're online."],
    [
      'download-failed',
      "The new version didn't finish downloading. Try again.",
    ],
    ['unsupported', "This browser can't check for updates."],
  ])('says what checking found: %s', async (found, words) => {
    checkForUpdate.mockResolvedValue(found)
    const wrapper = mount(AppVersionSection)

    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')
    await flushPromises()

    expect(liveText(wrapper)).toBe(words)
    expect(
      wrapper.get('[data-testid="check-for-updates"]').attributes('disabled')
    ).toBeUndefined()
  })

  it('offers the update once the one it found has downloaded', async () => {
    checkForUpdate.mockResolvedValue('downloaded')
    const wrapper = mount(AppVersionSection)
    await wrapper.get('[data-testid="check-for-updates"]').trigger('click')
    await flushPromises()

    updateReady.value = true
    await flushPromises()

    expect(liveText(wrapper)).toBe('A new version is ready.')
    expect(wrapper.find('[data-testid="update-now"]').exists()).toBe(true)
  })
})
