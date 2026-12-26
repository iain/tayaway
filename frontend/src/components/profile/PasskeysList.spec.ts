import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import PasskeysList from './PasskeysList.vue'
import type { Passkey } from '@/types'

const mockListPasskeys = vi.fn()
const mockRegisterPasskey = vi.fn()
const mockRenamePasskey = vi.fn()
const mockDeletePasskey = vi.fn()

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    listPasskeys: mockListPasskeys,
    registerPasskey: mockRegisterPasskey,
    renamePasskey: mockRenamePasskey,
    deletePasskey: mockDeletePasskey,
  }),
}))

const mockShowInfo = vi.fn()
const mockShowError = vi.fn()
vi.mock('@/stores', () => ({
  useNotificationsStore: () => ({
    showInfo: mockShowInfo,
    showError: mockShowError,
  }),
}))

const fakePasskey: Passkey = {
  id: 'pk-1',
  name: 'MacBook',
  aaguid: null,
  createdAt: '2026-01-01T00:00:00Z',
}

function findByText(wrapper: VueWrapper, selector: string, text: string) {
  return wrapper.findAll(selector).find((el) => el.text().includes(text))
}

describe('PasskeysList', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    mockListPasskeys.mockResolvedValue([fakePasskey])
    mockDeletePasskey.mockResolvedValue(undefined)
    mockRenamePasskey.mockResolvedValue(fakePasskey)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function mountAndLoad() {
    const wrapper = mount(PasskeysList, {
      global: {
        stubs: {
          BaseModal: {
            template: '<div v-if="open" data-testid="modal"><slot /></div>',
            props: ['open', 'title', 'preventClose'],
            emits: ['close'],
          },
          FormInput: {
            template:
              '<input :id="id" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
            props: [
              'id',
              'modelValue',
              'label',
              'placeholder',
              'maxlength',
              'required',
              'disabled',
            ],
            emits: ['update:modelValue'],
          },
          FormActions: {
            template:
              '<div><button type="button" data-role="cancel" @click="$emit(\'cancel\')">Cancel</button><button type="submit" :disabled="disabled">{{ submitLabel }}</button></div>',
            props: ['submitLabel', 'loading', 'disabled'],
            emits: ['cancel'],
          },
        },
      },
    })
    await flushPromises()
    return wrapper
  }

  it('shows passkeys after loading', async () => {
    const wrapper = await mountAndLoad()
    expect(wrapper.text()).toContain('MacBook')
  })

  it('shows error when loading fails', async () => {
    mockListPasskeys.mockRejectedValue(new Error('fail'))
    const wrapper = await mountAndLoad()
    expect(wrapper.text()).toContain('Could not load passkeys')
  })

  it('shows empty state when no passkeys', async () => {
    mockListPasskeys.mockResolvedValue([])
    const wrapper = await mountAndLoad()
    expect(wrapper.text()).toContain('No passkeys registered')
  })

  async function openModalAndContinue(wrapper: VueWrapper) {
    // Click "Add passkey" button
    const addBtn = findByText(wrapper, 'button', 'Add passkey')
    expect(addBtn).toBeTruthy()
    await addBtn!.trigger('click')
    await flushPromises()

    // Click "Continue" button
    const continueBtn = findByText(wrapper, 'button', 'Continue')
    expect(continueBtn).toBeTruthy()
    await continueBtn!.trigger('click')
    await flushPromises()
  }

  describe('registration — InvalidStateError', () => {
    it('shows error message instead of spinner', async () => {
      const wrapper = await mountAndLoad()

      const error = new Error('already registered')
      error.name = 'InvalidStateError'
      mockRegisterPasskey.mockRejectedValue(error)

      await openModalAndContinue(wrapper)

      // Should show the error message, not the spinner
      expect(wrapper.text()).toContain('already registered')
      expect(wrapper.text()).not.toContain('Follow your browser')
    })
  })

  describe('registration — generic error', () => {
    it('shows generic error message', async () => {
      const wrapper = await mountAndLoad()
      mockRegisterPasskey.mockRejectedValue(new Error('network fail'))

      await openModalAndContinue(wrapper)

      expect(wrapper.text()).toContain('Failed to register passkey')
    })
  })

  describe('cancel during name step deletes passkey', () => {
    it('calls deletePasskey on cancel', async () => {
      const createdPasskey = { ...fakePasskey, id: 'pk-new' }
      mockRegisterPasskey.mockResolvedValue(createdPasskey)

      const wrapper = await mountAndLoad()
      await openModalAndContinue(wrapper)

      // Now at name step — click the cancel button rendered by FormActions stub
      const cancelBtn = wrapper.find('[data-role="cancel"]')
      expect(cancelBtn.exists()).toBe(true)
      await cancelBtn.trigger('click')
      await flushPromises()

      expect(mockDeletePasskey).toHaveBeenCalledWith('pk-new')
      expect(wrapper.find('ul').findAll('li')).toHaveLength(1)
    })

    it('deletes it once when Cancel is pressed twice', async () => {
      mockRegisterPasskey.mockResolvedValue({ ...fakePasskey, id: 'pk-new' })
      mockDeletePasskey
        .mockReset()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValue({ status: 404 })
      const wrapper = await mountAndLoad()
      await openModalAndContinue(wrapper)

      const cancel = wrapper.find('[data-role="cancel"]')
      void cancel.trigger('click')
      void cancel.trigger('click')
      await flushPromises()

      expect(mockDeletePasskey).toHaveBeenCalledOnce()
      expect(wrapper.find('ul').findAll('li')).toHaveLength(1)
    })

    it('lists the passkey when it could not be deleted, as it still signs you in', async () => {
      mockRegisterPasskey.mockResolvedValue({
        ...fakePasskey,
        id: 'pk-new',
        name: 'iPhone',
      })
      mockDeletePasskey.mockRejectedValue(new TypeError('Failed to fetch'))
      const wrapper = await mountAndLoad()
      await openModalAndContinue(wrapper)

      await wrapper.find('[data-role="cancel"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('ul').text()).toContain('iPhone')
      expect(mockShowError).toHaveBeenCalled()
    })
  })

  describe('delete', () => {
    async function pressDelete(wrapper: VueWrapper) {
      await findByText(wrapper, 'button', 'Delete passkey')!.trigger('click')
    }

    async function confirm(wrapper: VueWrapper) {
      const modal = wrapper.find('[data-testid="modal"]')
      await modal
        .findAll('button')
        .find((button) => button.text() === 'Delete passkey')!
        .trigger('click')
      await flushPromises()
    }

    it('asks first', async () => {
      const wrapper = await mountAndLoad()
      await pressDelete(wrapper)

      expect(wrapper.find('[data-testid="modal"]').text()).toContain('MacBook')
      expect(mockDeletePasskey).not.toHaveBeenCalled()
    })

    it('takes it off the list once the server has removed it', async () => {
      const wrapper = await mountAndLoad()
      await pressDelete(wrapper)
      await confirm(wrapper)

      expect(mockDeletePasskey).toHaveBeenCalledWith('pk-1')
      expect(wrapper.text()).not.toContain('MacBook')
      expect(wrapper.text()).toContain('No passkeys registered')
    })

    it('keeps it when it could not be deleted', async () => {
      mockDeletePasskey.mockRejectedValue(new TypeError('Failed to fetch'))
      const wrapper = await mountAndLoad()
      await pressDelete(wrapper)
      await confirm(wrapper)

      expect(wrapper.find('[role="alert"]').exists()).toBe(true)
      expect(wrapper.find('ul').text()).toContain('MacBook')
    })
  })

  describe('rename with rollback', () => {
    it('reverts optimistic update on API failure', async () => {
      mockRenamePasskey.mockRejectedValue(new Error('rename failed'))

      const wrapper = await mountAndLoad()

      // Click rename button
      const renameBtn = findByText(wrapper, 'button', 'Rename passkey')
      expect(renameBtn).toBeTruthy()
      await renameBtn!.trigger('click')
      await flushPromises()

      // Find the rename input and change the value
      const input = wrapper.find('input[type="text"]')
      await input.setValue('New Name')
      await wrapper.find('form').trigger('submit')
      await flushPromises()

      // After API failure, should revert to original name
      expect(wrapper.text()).toContain('MacBook')
    })
  })
})
