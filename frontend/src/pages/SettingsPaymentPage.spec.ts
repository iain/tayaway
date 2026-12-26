import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import SettingsPaymentPage from './SettingsPaymentPage.vue'

describe('SettingsPaymentPage', () => {
  beforeEach(() => setActivePinia(createPinia()))

  async function openHolderName() {
    const auth = useAuthStore()
    auth.account = {
      id: 'user-1',
      email: 'user-1@example.com',
      name: 'Test',
      phoneNumber: null,
      birthday: null,
      locationName: null,
      latitude: null,
      longitude: null,
      iban: null,
      ibanHolderName: 'T. Old',
      timezone: null,
    }
    const save = vi.spyOn(auth, 'updateProfile').mockResolvedValue()
    const page = mount(SettingsPaymentPage)
    await page
      .get('[data-testid="edit-iban-holder-name-button"]')
      .trigger('click')
    return { auth, save, page }
  }

  // The editor keeps the name it was opened with
  it('leaves a name changed on another device when saving without a change', async () => {
    const { auth, save, page } = await openHolderName()

    auth.account = { ...auth.account!, ibanHolderName: 'T. New' }
    await page.get('form').trigger('submit')
    await flushPromises()

    expect(save).not.toHaveBeenCalled()
    expect(page.find('form').exists()).toBe(false)
  })

  it('saves a changed name', async () => {
    const { save, page } = await openHolderName()

    await page.get('form input').setValue('T. Newer')
    await page.get('form').trigger('submit')

    expect(save).toHaveBeenCalledExactlyOnceWith({ ibanHolderName: 'T. Newer' })
  })
})
