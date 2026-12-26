import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from '@/stores/workspace'
import { useSubmit, type Submit } from './useSubmit'

describe('useSubmit', () => {
  let form: Submit
  let page: VueWrapper
  let answer: (id: string) => void
  let refuse: () => void
  const done = vi.fn()

  const save = vi.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        answer = resolve
        refuse = () => reject(new Error('Refused'))
      })
  )

  beforeEach(() => {
    setActivePinia(createPinia())
    useWorkspaceStore().currentWorkspaceId = 'ws-1'
    save.mockClear()
    done.mockReset()
    page = mount({
      setup() {
        form = useSubmit("Couldn't create it.")
        return () => null
      },
    })
  })

  afterEach(() => page.unmount())

  it('goes on with what was made', async () => {
    const submitted = form.submit(save, done)
    expect(form.saving).toBe(true)

    answer('new')
    await submitted

    expect(done).toHaveBeenCalledExactlyOnceWith('new', false)
    expect(form.saving).toBe(false)
  })

  it('saves once', async () => {
    void form.submit(save, done)
    await form.submit(save, done)

    expect(save).toHaveBeenCalledOnce()
  })

  it('is saving until what comes after is done too', async () => {
    let finish = () => {}
    done.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    const submitted = form.submit(save, done)
    answer('new')
    await vi.waitFor(() => expect(done).toHaveBeenCalled())
    expect(form.saving).toBe(true)

    finish()
    await submitted
    expect(form.saving).toBe(false)
  })

  it('says so when it is refused, until the next try', async () => {
    const submitted = form.submit(save, done)
    refuse()
    await submitted

    expect(form.error).toBe("Couldn't create it.")
    expect(form.saving).toBe(false)
    expect(done).not.toHaveBeenCalled()

    void form.submit(save, done)
    expect(form.error).toBeNull()
  })

  it('says it was created when what comes after goes wrong', async () => {
    done.mockRejectedValue(new Error('Page not found'))
    const submitted = form.submit(save, done)
    answer('new')

    await expect(submitted).rejects.toThrow('Page not found')
    expect(form.error).toContain('It was created')
    expect(form.saving).toBe(false)
  })

  it('leaves the user alone once the page is gone', async () => {
    const submitted = form.submit(save, done)
    page.unmount()

    answer('new')
    await submitted

    expect(done).not.toHaveBeenCalled()
  })

  it('says whether the user went to another workspace meanwhile', async () => {
    const submitted = form.submit(save, done)
    useWorkspaceStore().currentWorkspaceId = 'ws-2'

    answer('new')
    await submitted

    expect(done).toHaveBeenCalledExactlyOnceWith('new', true)
  })

  it('has nothing to do with an earlier save once it starts anew', async () => {
    const first = form.submit(save, done)
    const refuseFirst = refuse
    form.reset()
    expect(form.saving).toBe(false)

    void form.submit(save, done)
    refuseFirst()
    await first

    expect(form.saving).toBe(true)
    expect(form.error).toBeNull()
    expect(done).not.toHaveBeenCalled()
  })
})
