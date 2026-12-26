import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { useEditor } from './useEditor'

const place = { name: 'Paris', lat: 48 as number | null, note: '' }

describe('useEditor', () => {
  let scope: EffectScope
  let live: ReturnType<typeof ref<typeof place>>
  const save = vi.fn<(changes: object, seen: object) => Promise<unknown>>()

  function editor(
    options: Partial<Parameters<typeof useEditor<typeof place>>[0]> = {}
  ) {
    return scope.run(() =>
      useEditor({ values: () => ({ ...live.value! }), save, ...options })
    )!
  }

  beforeEach(() => {
    scope = effectScope()
    live = ref({ ...place })
    save.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    scope.stop()
  })

  it('opens with the values there are now', () => {
    const edit = editor()
    live.value = { ...place, name: 'Rome' }

    edit.open()

    expect(edit.isOpen).toBe(true)
    expect(edit.draft).toEqual({ ...place, name: 'Rome' })
  })

  it('focuses the field once it is there', async () => {
    const focus = vi.fn()
    editor({ focus }).open()

    expect(focus).not.toHaveBeenCalled()
    await nextTick()
    expect(focus).toHaveBeenCalledOnce()
  })

  it('keeps what was typed when it is opened again while open', () => {
    const edit = editor()
    edit.open()
    edit.draft.name = 'Rome'

    edit.open()

    expect(edit.draft.name).toBe('Rome')
  })

  it('sends only what changed, with what its user saw, and closes', async () => {
    const edit = editor()
    edit.open()
    edit.draft.name = 'Rome'

    await edit.save()

    expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'Rome' }, place)
    expect(edit.isOpen).toBe(false)
  })

  it('sends nothing when nothing changed', async () => {
    const edit = editor()
    edit.open()

    await edit.save()

    expect(save).not.toHaveBeenCalled()
    expect(edit.isOpen).toBe(false)
  })

  it('sends fields that belong together as one', async () => {
    const edit = editor({ groups: [['name', 'lat']] })
    edit.open()
    edit.draft.name = 'Paris, Texas'

    await edit.save()

    expect(save).toHaveBeenCalledWith({ name: 'Paris, Texas', lat: 48 }, place)
  })

  it('tidies what was typed before it compares and sends', async () => {
    const edit = editor({
      tidy: (draft) => ({ ...draft, name: draft.name.trim() }),
    })
    edit.open()
    edit.draft.name = ' Paris '
    await edit.save()
    expect(save).not.toHaveBeenCalled()

    edit.open()
    edit.draft.name = ' Rome '
    await edit.save()
    expect(save).toHaveBeenCalledWith({ name: 'Rome' }, place)
  })

  describe('when someone else changes it meanwhile', () => {
    it('shows their value in a field you left alone', async () => {
      const edit = editor()
      edit.open()
      edit.draft.note = 'Bring cheese'

      live.value = { ...place, name: 'Rome' }
      await nextTick()
      expect(edit.draft).toEqual({
        ...place,
        name: 'Rome',
        note: 'Bring cheese',
      })

      await edit.save()
      expect(save).toHaveBeenCalledWith(
        { note: 'Bring cheese' },
        { ...place, name: 'Rome' }
      )
    })

    it('keeps your text, and says you saw the value from before', async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'

      live.value = { ...place, name: 'Oslo' }
      await nextTick()
      expect(edit.draft.name).toBe('Rome')

      await edit.save()
      expect(save).toHaveBeenCalledWith({ name: 'Rome' }, place)
    })

    it('leaves their value when you type yours back to what it was', async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'
      live.value = { ...place, name: 'Oslo' }
      await nextTick()
      edit.draft.name = 'Paris'

      await edit.save()

      expect(save).not.toHaveBeenCalled()
    })

    it("doesn't touch what you're typing when it changes nothing there", async () => {
      const edit = editor({
        tidy: (draft) => ({ ...draft, name: draft.name.trim() }),
      })
      edit.open()
      edit.draft.name = 'Paris '

      live.value = { ...place, note: 'Bring cheese' }
      await nextTick()

      expect(edit.draft.name).toBe('Paris ')
      expect(edit.draft.note).toBe('Bring cheese')
    })

    it('keeps fields that belong together as you had them', async () => {
      const edit = editor({ groups: [['name', 'lat']] })
      edit.open()
      edit.draft.name = 'Paris, Texas'

      live.value = { ...place, name: 'Rome', lat: 41 }
      await nextTick()

      expect(edit.draft).toEqual({ ...place, name: 'Paris, Texas' })
    })
  })

  describe('while it saves', () => {
    let answer: () => void
    let refuse: () => void

    beforeEach(() => {
      save.mockImplementation(
        () =>
          new Promise<void>((resolve, reject) => {
            answer = resolve
            refuse = () => reject(new Error('Refused'))
          })
      )
    })

    it('saves once', async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'

      const saved = edit.save()
      expect(edit.saving).toBe(true)
      await edit.save()
      answer()
      await saved

      expect(save).toHaveBeenCalledOnce()
      expect(edit.saving).toBe(false)
    })

    it('stays open with the text and an error when refused', async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'

      const saved = edit.save()
      refuse()
      await saved

      expect(edit.isOpen).toBe(true)
      expect(edit.draft.name).toBe('Rome')
      expect(edit.error).toBe("Couldn't save. Try again.")

      edit.cancel()
      edit.open()
      expect(edit.error).toBeNull()
    })

    it('shows what others changed meanwhile once refused', async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'

      const saved = edit.save()
      live.value = { ...place, note: 'Bring cheese' }
      await nextTick()
      refuse()
      await saved

      expect(edit.draft).toEqual({
        ...place,
        name: 'Rome',
        note: 'Bring cheese',
      })
    })

    it("doesn't close one opened since", async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'
      const saved = edit.save()

      edit.cancel()
      edit.open()
      answer()
      await saved

      expect(edit.isOpen).toBe(true)
    })

    it('keeps quiet about a refusal in one opened since', async () => {
      const edit = editor()
      edit.open()
      edit.draft.name = 'Rome'
      const saved = edit.save()

      edit.cancel()
      edit.open()
      refuse()
      await saved

      expect(edit.error).toBeNull()
    })
  })

  it('sends a value given to it, whatever was typed or seen', async () => {
    const edit = editor()
    edit.open()
    edit.draft.name = 'Rome'

    await edit.send({ note: '' })

    expect(save).toHaveBeenCalledExactlyOnceWith({ note: '' }, place)
    expect(edit.isOpen).toBe(false)
  })

  it('keeps the values it was opened with for a field that searches', async () => {
    const edit = editor({ isSearch: true })
    edit.open()

    live.value = { ...place, name: 'Rome' }
    await nextTick()
    expect(edit.draft.name).toBe('Paris')

    edit.draft.name = 'Oslo'
    await edit.save()
    expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'Oslo' }, place)
  })

  it('says whether its user changed anything', async () => {
    const edit = editor()
    edit.open()
    live.value = { ...place, name: 'Rome' }
    await nextTick()
    expect(edit.isChanged()).toBe(false)

    edit.draft.name = 'Oslo'
    expect(edit.isChanged()).toBe(true)
  })

  it('sends nothing once it is closed', async () => {
    const edit = editor()
    edit.open()
    edit.draft.name = 'Rome'
    edit.cancel()

    await edit.save()

    expect(save).not.toHaveBeenCalled()
  })

  it('can save again in a new edit while the last one is still being saved', async () => {
    let finishFirst = () => {}
    save.mockReturnValueOnce(
      new Promise<void>((resolve) => (finishFirst = resolve))
    )
    const edit = editor()
    edit.open()
    edit.draft.name = 'Rome'
    const first = edit.save()
    edit.cancel()

    edit.open()
    expect(edit.saving).toBe(false)
    edit.draft.name = 'Oslo'
    let finishSecond = () => {}
    save.mockReturnValueOnce(
      new Promise<void>((resolve) => (finishSecond = resolve))
    )
    const second = edit.save()
    finishFirst()
    await first

    expect(save).toHaveBeenCalledTimes(2)
    expect(edit.saving).toBe(true)
    expect(edit.isOpen).toBe(true)
    finishSecond()
    await second
    expect(edit.isOpen).toBe(false)
  })
})
