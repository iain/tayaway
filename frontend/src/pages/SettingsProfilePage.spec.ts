import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { formatDateDisplay } from '@/utils/date'
import SettingsProfilePage from './SettingsProfilePage.vue'

function signIn(birthday: string | null = null): void {
  useAuthStore().account = {
    id: 'user-1',
    email: 'user-1@example.com',
    name: 'Test',
    phoneNumber: null,
    birthday,
    locationName: null,
    latitude: null,
    longitude: null,
    iban: null,
    ibanHolderName: null,
    timezone: null,
  }
}

function saveButton(page: VueWrapper) {
  return page.findAll('button').find((button) => button.text() === 'Save')
}

describe('SettingsProfilePage', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  // The native date input renders in the browser's locale, which the app
  // cannot control — someone thinking DD/MM can type Feb 8 into an MM/DD
  // field and get Aug 2. The preview spells the month out so the mistake is
  // visible before it is saved.
  it('previews the picked birthday with the month spelled out', async () => {
    signIn()
    const page = mount(SettingsProfilePage)

    await page.find('[data-testid="edit-birthday-button"]').trigger('click')
    await page.find('input[type="date"]').setValue('1990-08-02')

    expect(page.find('[data-testid="birthday-preview"]').text()).toBe(
      formatDateDisplay('1990-08-02')
    )
  })

  it.each([
    ['contact', { phoneNumber: '+31 6 1' }, { phoneNumber: '+31 6 2' }],
    [
      'address',
      { locationName: 'Texel', latitude: 53.1, longitude: 4.8 },
      { locationName: 'Ameland', latitude: 53.4, longitude: 5.7 },
    ],
  ])(
    'leaves a %s changed on another device when saving without a change',
    async (field, before, after) => {
      signIn()
      const auth = useAuthStore()
      const save = vi.spyOn(auth, 'updateProfile').mockResolvedValue()
      auth.account = { ...auth.account!, ...before }
      const page = mount(SettingsProfilePage, { attachTo: document.body })

      await page.get(`[data-testid="edit-${field}-button"]`).trigger('click')
      auth.account = { ...auth.account!, ...after }
      await saveButton(page)!.trigger('click')
      await flushPromises()

      expect(save).not.toHaveBeenCalled()
      expect(saveButton(page)).toBeUndefined()
      page.unmount()
    }
  )

  it.each([
    ['address', 'locationName', 'Texel', 'Ameland'],
    ['timezone', 'timezone', 'Europe/Paris', 'Europe/Rome'],
  ])(
    'keeps what is typed to search for another %s when it changes on another device',
    async (editor, field, before, after) => {
      signIn()
      const auth = useAuthStore()
      auth.account = { ...auth.account!, [field]: before }
      const page = mount(SettingsProfilePage, { attachTo: document.body })
      await page.get(`[data-testid="edit-${editor}-button"]`).trigger('click')
      const input = page.get('input')
      await input.setValue('Auck')

      auth.account = { ...auth.account!, [field]: after }
      await flushPromises()

      expect(input.element.value).toBe('Auck')
      page.unmount()
    }
  )

  it('saves a changed field', async () => {
    signIn()
    const save = vi.spyOn(useAuthStore(), 'updateProfile').mockResolvedValue()
    const page = mount(SettingsProfilePage)

    await page.get('[data-testid="edit-contact-button"]').trigger('click')
    await page.get('input[type="tel"]').setValue('+31 6 1')
    await page.get('form').trigger('submit')

    expect(save).toHaveBeenCalledExactlyOnceWith(
      { phoneNumber: '+31 6 1' },
      { phoneNumber: '' }
    )
  })

  it('removes a phone number, also when another one was being typed', async () => {
    signIn()
    const auth = useAuthStore()
    auth.account = { ...auth.account!, phoneNumber: '+31 6 1' }
    const save = vi.spyOn(auth, 'updateProfile').mockResolvedValue()
    const page = mount(SettingsProfilePage)

    await page.get('[data-testid="edit-contact-button"]').trigger('click')
    await page.get('input[type="tel"]').setValue('+31 6 2')
    await page
      .findAll('button')
      .find((button) => button.text() === 'Remove phone')!
      .trigger('click')

    expect(save).toHaveBeenCalledExactlyOnceWith(
      { phoneNumber: '' },
      { phoneNumber: '+31 6 1' }
    )
  })
})
