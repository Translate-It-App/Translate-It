import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { matchesShortcutEvent, parseShortcut } from '@/core/managers/content/shortcuts/shortcutKeys.js'
import ShortcutPicker from './ShortcutPicker.vue'

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: (key) => key })
}))

function sendKey(type, key, modifiers = {}) {
  window.dispatchEvent(new KeyboardEvent(type, { key, cancelable: true, ...modifiers }))
}

describe('ShortcutPicker', () => {
  let picker

  beforeEach(async () => {
    picker = mount(ShortcutPicker, { props: { modelValue: 'Ctrl+Shift+?' } })
    await picker.get('.shortcut-button').trigger('click')
  })

  afterEach(() => {
    picker.unmount()
    vi.unstubAllGlobals()
  })

  it.each([
    ['primary key first', [
      ['?', { ctrlKey: true, shiftKey: true }],
      ['Shift', { ctrlKey: true }],
      ['Control']
    ]],
    ['modifier first', [
      ['Control', { shiftKey: true }],
      ['?', { shiftKey: true }],
      ['Shift']
    ]]
  ])('preserves modifiers when releasing the %s', async (_order, releases) => {
    sendKey('keydown', '?', { ctrlKey: true, shiftKey: true })
    for (const [key, modifiers] of releases) {
      sendKey('keyup', key, modifiers)
    }

    await nextTick()
    expect(picker.findAll('.kbd-key').map((key) => key.text())).toEqual(['Ctrl', 'Shift', '?'])
    await picker.get('.action-btn.confirm').trigger('click')
    expect(picker.emitted('update:modelValue')).toEqual([['Ctrl+Shift+?']])
  })

  it('ignores a repeated key after releasing a modifier', async () => {
    sendKey('keydown', '?', { ctrlKey: true, shiftKey: true })
    sendKey('keyup', 'Shift', { ctrlKey: true })
    sendKey('keydown', '?', { ctrlKey: true, repeat: true })
    sendKey('keyup', '?', { ctrlKey: true })
    sendKey('keyup', 'Control')
    sendKey('keydown', 'Enter')

    expect(picker.emitted('update:modelValue')).toEqual([['Ctrl+Shift+?']])
  })

  it.each([
    ['the default question-mark chord', '?', { ctrlKey: true, shiftKey: true }, 'Ctrl+Shift+?'],
    ['a literal plus key', '+', { ctrlKey: true, shiftKey: true }, 'Ctrl+Shift++'],
    ['an existing two-key combination', '/', { ctrlKey: true }, 'Ctrl+/']
  ])('can replace a captured chord with %s and restore it', async (_label, key, modifiers, expected) => {
    sendKey('keydown', 'K', { ctrlKey: true, shiftKey: true })
    sendKey('keyup', 'K', { ctrlKey: true, shiftKey: true })
    sendKey('keyup', 'Shift', { ctrlKey: true })
    sendKey('keyup', 'Control')
    if (modifiers.altKey) sendKey('keydown', 'Alt', { altKey: true })
    sendKey('keydown', key, modifiers)
    sendKey('keyup', key, modifiers)
    if (modifiers.altKey) sendKey('keyup', 'Shift', { altKey: true, metaKey: true })
    sendKey('keydown', 'Enter')

    expect(picker.emitted('update:modelValue')).toEqual([[expected]])
    await picker.setProps({ modelValue: expected })
    expect(picker.get('.shortcut-display').text()).toBe(expected.replace('Cmd', '⌘'))
    expect(picker.findAll('.kbd-key').at(-1).text()).toBe(key)
    const parsed = parseShortcut(picker.props('modelValue'))
    expect(matchesShortcutEvent(new KeyboardEvent('keydown', { key, ...modifiers }), parsed)).toBe(true)
    expect(matchesShortcutEvent(new KeyboardEvent('keydown', { key }), parsed)).toBe(false)
  })

  it('cancels recording without changing the saved shortcut', async () => {
    sendKey('keydown', 'K', { ctrlKey: true, shiftKey: true })
    sendKey('keydown', 'Escape')
    await nextTick()

    expect(picker.emitted('update:modelValue')).toBeUndefined()
    expect(picker.get('.shortcut-display').text()).toBe('Ctrl+Shift+?')
  })

  it('preserves logical punctuation when its physical key is Slash', async () => {
    sendKey('keydown', '?', { code: 'Slash', ctrlKey: true, shiftKey: true })
    sendKey('keydown', 'Enter')

    expect(picker.emitted('update:modelValue')).toEqual([['Ctrl+Shift+?']])
    expect(matchesShortcutEvent(new KeyboardEvent('keydown', {
      key: '?', code: 'Slash', ctrlKey: true, shiftKey: true,
    }), parseShortcut('Ctrl+Shift+?'))).toBe(true)
  })

  it('preserves a non-US logical key when its physical key is Slash', async () => {
    sendKey('keydown', 'ø', { code: 'Slash', ctrlKey: true })
    sendKey('keydown', 'Enter')

    expect(picker.emitted('update:modelValue')).toEqual([['Ctrl+Ø']])
    expect(matchesShortcutEvent(new KeyboardEvent('keydown', {
      key: 'ø', code: 'Slash', ctrlKey: true,
    }), parseShortcut('Ctrl+Ø'))).toBe(true)
  })

})
