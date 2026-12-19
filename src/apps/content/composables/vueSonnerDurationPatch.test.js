import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { Toaster, toast } from 'vue-sonner'

describe('Vue Sonner persistent toast duration updates', () => {
  let toaster

  afterEach(() => {
    toast.dismiss()
    toaster?.unmount()
    toaster = undefined
    if (vi.isFakeTimers()) vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })

  it.each([
    ['success', 'Completed'],
    ['error', 'Failed'],
  ])('expires a loading toast when updated to %s', async (type, message) => {
    toaster = mount(Toaster, { attachTo: document.body })
    vi.useFakeTimers()
    toast.loading('Working', { id: 'transition', duration: Infinity })
    await nextTick()
    await Promise.resolve()
    const toastNode = document.querySelector('[data-sonner-toast]')
    expect(toastNode).not.toBeNull()
    expect(toastNode.textContent).toContain('Working')

    toast[type](message, { id: 'transition', duration: 100 })
    await nextTick()
    await nextTick()
    expect(document.querySelector('[data-sonner-toast]')).toBe(toastNode)
    expect(toastNode.textContent).toContain(message)

    toast.loading('Keep waiting', { id: 'unrelated-persistent', duration: Infinity })
    await nextTick()
    await nextTick()
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(100)
    await nextTick()
    expect(toastNode.getAttribute('data-removed')).toBe('true')
    expect(document.querySelector('[data-sonner-toast][data-type="loading"]')).not.toBeNull()

    await vi.advanceTimersByTimeAsync(500)
    await nextTick()
    expect(document.querySelector('[data-sonner-toast]')).not.toBe(toastNode)
    expect(document.querySelector('[data-sonner-toast][data-type="loading"]')).not.toBeNull()
  })

  it('preserves the remaining duration when a persistent loading toast is paused', async () => {
    toaster = mount(Toaster, { attachTo: document.body })
    vi.useFakeTimers()
    toast.loading('Working', { id: 'paused-transition', duration: Infinity })
    await nextTick()
    await Promise.resolve()

    const toastNode = document.querySelector('[data-sonner-toast]')
    expect(toastNode).not.toBeNull()
    toast.success('Completed', { id: 'paused-transition', duration: 1000 })
    await nextTick()
    await nextTick()

    await vi.advanceTimersByTimeAsync(400)
    const toasterNode = document.querySelector('[data-sonner-toaster]')
    toasterNode.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    await nextTick()
    await vi.advanceTimersByTimeAsync(1200)
    await nextTick()
    expect(document.querySelector('[data-sonner-toast]')).toBe(toastNode)
    expect(toastNode.getAttribute('data-removed')).not.toBe('true')

    toasterNode.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    await nextTick()
    await vi.advanceTimersByTimeAsync(599)
    await nextTick()
    expect(document.querySelector('[data-sonner-toast]')).toBe(toastNode)

    await vi.advanceTimersByTimeAsync(1)
    await nextTick()
    expect(toastNode.getAttribute('data-removed')).toBe('true')
  })
})
