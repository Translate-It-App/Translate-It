import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import TextFieldIcon from './TextFieldIcon.vue';

// Mock composables
vi.mock('@/composables/core/useResourceTracker.js', () => ({
  useResourceTracker: () => ({
    trackTimeout: vi.fn((fn, delay) => setTimeout(fn, delay))
  })
}));

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({
    t: vi.fn((key) => key)
  })
}));

vi.mock('@/store/modules/mobile.js', () => ({
  useMobileStore: () => ({
    isFullscreen: false
  })
}));

vi.mock('@/features/settings/stores/settings.js', async () => {
  const { reactive } = await import('vue');
  const settingsStore = reactive({ isDarkTheme: false });
  return {
    useSettingsStore: () => settingsStore,
  };
});

import { useSettingsStore } from '@/features/settings/stores/settings.js';

describe('TextFieldIcon.vue', () => {
  const defaultProps = {
    id: 'test-icon',
    position: { top: 100, left: 200, placement: 'top-right' },
    positioningMode: 'absolute'
  };

  it('should render correctly with given position', () => {
    const wrapper = mount(TextFieldIcon, {
      props: defaultProps
    });

    const button = wrapper.find('button');
    expect(button.exists()).toBe(true);
    expect(button.attributes('id')).toBe('test-icon');
    
    const style = button.attributes('style');
    expect(style).toContain('top: 100px');
    expect(style).toContain('left: 200px');
    expect(style).toContain('position: absolute');
  });

  it('reactively applies theme without changing icon state or position', async () => {
    useSettingsStore().isDarkTheme = false;
    const wrapper = mount(TextFieldIcon, { props: defaultProps });
    const button = wrapper.find('button');
    const positionBeforeThemeChange = button.attributes('style');
    expect(button.classes()).not.toContain('dark');
    expect(button.classes()).toContain('is-collapsed');

    useSettingsStore().isDarkTheme = true;
    await nextTick();
    expect(button.classes()).toContain('dark');
    expect(button.classes()).toContain('is-collapsed');
    expect(button.attributes('style')).toBe(positionBeforeThemeChange);

    useSettingsStore().isDarkTheme = false;
    await nextTick();
    expect(button.classes()).not.toContain('dark');
    expect(button.classes()).toContain('is-collapsed');
  });

  it('renders an initially dark theme', () => {
    useSettingsStore().isDarkTheme = true;
    const wrapper = mount(TextFieldIcon, { props: defaultProps });
    expect(wrapper.find('button').classes()).toContain('dark');
    expect(wrapper.find('button').classes()).toContain('is-collapsed');
  });

  it('reactively follows Auto theme system preference changes while expanded', async () => {
    useSettingsStore().isDarkTheme = false;
    const wrapper = mount(TextFieldIcon, { props: defaultProps });
    const button = wrapper.find('button');
    await button.trigger('focus');
    expect(button.classes()).not.toContain('is-collapsed');

    // The settings store's isDarkTheme getter reflects Auto/system changes.
    useSettingsStore().isDarkTheme = true;
    await nextTick();
    expect(button.classes()).toContain('dark');
    expect(button.classes()).not.toContain('is-collapsed');
    useSettingsStore().isDarkTheme = false;
    await nextTick();
    expect(button.classes()).not.toContain('dark');
    expect(button.classes()).not.toContain('is-collapsed');
  });

  it('uses calculated top-left coordinates without placement transforms', () => {
    const wrapper = mount(TextFieldIcon, {
      props: {
        ...defaultProps,
        position: { top: 100, left: 200, placement: 'top-right' }
      }
    });

    const style = wrapper.find('button').attributes('style');
    expect(style).not.toContain('transform: translate');
  });

  it('should emit click event when clicked', async () => {
    const wrapper = mount(TextFieldIcon, {
      props: defaultProps
    });

    await wrapper.find('button').trigger('click');
    expect(wrapper.emitted('click')).toBeTruthy();
    expect(wrapper.emitted('click')[0][0]).toBe('test-icon');
  });

  it('preserves editor focus on pointer activation', async () => {
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    const wrapper = mount(TextFieldIcon, { props: defaultProps, attachTo: document.body });
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });

    wrapper.find('button').element.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field);
    wrapper.unmount();
    field.remove();
  });

  it('should NOT render when visible is false', () => {
    const wrapper = mount(TextFieldIcon, {
      props: {
        ...defaultProps,
        visible: false
      }
    });

    expect(wrapper.find('button').exists()).toBe(false);
  });

  it('resets transient hover and focus presentation while hidden', async () => {
    const wrapper = mount(TextFieldIcon, { props: defaultProps });
    await wrapper.find('button').trigger('mouseenter');
    expect(wrapper.find('button').classes()).not.toContain('is-collapsed');
    await wrapper.find('button').trigger('focus');

    await wrapper.setProps({ visible: false });
    await nextTick();
    expect(wrapper.find('button').exists()).toBe(false);

    await wrapper.setProps({ visible: true });
    await nextTick();
    expect(wrapper.find('button').classes()).toContain('is-collapsed');
    await wrapper.find('button').trigger('mouseenter');
    expect(wrapper.find('button').classes()).not.toContain('is-collapsed');
    await wrapper.find('button').trigger('mouseleave');
    expect(wrapper.find('button').classes()).toContain('is-collapsed');
    await wrapper.find('button').trigger('focus');
    expect(wrapper.find('button').classes()).not.toContain('is-collapsed');
  });

  it('should handle keyboard interaction (Enter)', async () => {
    const wrapper = mount(TextFieldIcon, {
      props: defaultProps
    });

    await wrapper.find('button').trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('click')).toBeTruthy();
  });

  it('should update position when prop changes', async () => {
    const wrapper = mount(TextFieldIcon, {
      props: defaultProps
    });

    await wrapper.setProps({
      position: { top: 300, left: 400, placement: 'bottom-left' }
    });

    const style = wrapper.find('button').attributes('style');
    expect(style).toContain('top: 300px');
    expect(style).toContain('left: 400px');
    expect(wrapper.emitted('position-updated')).toBeTruthy();
  });

  it('renders a fixed 24px button with a collapsed dot, expanding on keyboard focus', async () => {
    const wrapper = mount(TextFieldIcon, {
      props: { ...defaultProps, position: { top: 1, left: 2, width: 24, height: 24, placement: 'inside-right' } }
    });
    const button = wrapper.find('button');
    expect(button.classes()).toContain('is-collapsed');
    expect(button.find('.ti-field-icon__dot').exists()).toBe(true);
    expect(button.find('.ti-field-icon__svg').exists()).toBe(true);
    await button.trigger('click');
    await button.trigger('focus');
    expect(button.classes()).not.toContain('is-collapsed');
    expect(button.classes()).toContain('size-small');
    await button.trigger('click');
    await button.trigger('keydown', { key: ' ' });
    expect(wrapper.emitted('click')).toHaveLength(3);
  });

  it('keeps mobile 32px dimensions expanded and routes icon blur events', async () => {
    const wrapper = mount(TextFieldIcon, {
      props: { ...defaultProps, position: { top: 1, left: 2, width: 32, height: 32, placement: 'inside-right' } }
    });
    const button = wrapper.find('button');
    expect(button.classes()).not.toContain('is-collapsed');
    expect(button.classes()).toContain('size-mobile');
    await button.trigger('blur');
    expect(wrapper.emitted('focus').at(-1)[0]).toMatchObject({ id: 'test-icon', type: 'blur' });
  });

  it('keeps desktop 28px presentation collapsed until hover or keyboard focus', async () => {
    const wrapper = mount(TextFieldIcon, {
      props: { ...defaultProps, position: { top: 1, left: 2, width: 28, height: 28, placement: 'inside-right' } }
    });
    const button = wrapper.find('button');
    expect(button.classes()).toContain('size-medium');
    expect(button.classes()).toContain('is-collapsed');

    await button.trigger('mouseenter');
    expect(button.classes()).not.toContain('is-collapsed');
    await button.trigger('mouseleave');
    expect(button.classes()).toContain('is-collapsed');
    await button.trigger('focus');
    expect(button.classes()).not.toContain('is-collapsed');
    await button.trigger('blur');
    expect(button.classes()).toContain('is-collapsed');
  });
});
