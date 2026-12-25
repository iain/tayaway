import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import StorageClosedNotice from './StorageClosedNotice.vue'

const { reload } = vi.hoisted(() => ({ reload: vi.fn() }))
vi.mock('@/api/restartPage', () => ({ restartPage: reload }))

describe('StorageClosedNotice', () => {
  it('[SYNC-G-105] warns that changes may not be saved, and reloads the app', async () => {
    const wrapper = mount(StorageClosedNotice)

    expect(wrapper.get('[role="alert"]').text()).toContain(
      "Your changes can't be saved right now"
    )
    await wrapper.get('button').trigger('click')

    expect(reload).toHaveBeenCalledOnce()
  })
})
