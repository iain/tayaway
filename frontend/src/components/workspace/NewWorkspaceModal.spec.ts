import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useCommandQueueStore } from '@/stores/commandQueue'
import { useWorkspaceStore } from '@/stores/workspace'
import { okResponse } from '@/test/factories'
import NewWorkspaceModal from './NewWorkspaceModal.vue'

describe('NewWorkspaceModal', () => {
  let dialog: VueWrapper
  let answer: () => void
  let refuse: () => void

  beforeEach(async () => {
    setActivePinia(createPinia())
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
    vi.spyOn(useCommandQueueStore(), 'enqueue').mockReturnValue(
      new Promise((resolve, reject) => {
        answer = () => resolve(okResponse({ objects: [] }) as never)
        refuse = () => reject(new Error('Refused'))
      })
    )
    dialog = mount(NewWorkspaceModal, {
      props: { open: true },
      attachTo: document.body,
    })
    await dialog.get('input').setValue('Club')
    await dialog.get('form').trigger('submit')
  })

  afterEach(() => dialog.unmount())

  it('moves into the new workspace', async () => {
    answer()
    await flushPromises()

    const [id] = dialog.emitted<[string]>('created')![0]!
    expect(useWorkspaceStore().currentWorkspaceId).toBe(id)
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('stays in the workspace you are in once the dialog is closed', async () => {
    dialog.unmount()

    answer()
    await flushPromises()

    expect(useWorkspaceStore().currentWorkspaceId).toBe('ws-1')
  })

  it('stays in the workspace you went to meanwhile', async () => {
    useWorkspaceStore().currentWorkspaceId = 'ws-2'

    answer()
    await flushPromises()

    expect(useWorkspaceStore().currentWorkspaceId).toBe('ws-2')
    expect(dialog.emitted('created')).toBeUndefined()
    expect(dialog.emitted('close')).toHaveLength(1)
  })

  it('keeps the name when it is refused', async () => {
    refuse()
    await flushPromises()

    expect(dialog.get('[role="alert"]').text()).toContain("Couldn't create")
    expect(dialog.get<HTMLInputElement>('input').element.value).toBe('Club')
    expect(dialog.emitted('close')).toBeUndefined()
  })
})
