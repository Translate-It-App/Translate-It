import { describe, it, expect, vi, afterEach } from "vitest";
import { mount } from "@vue/test-utils";
import ShortcutPicker from "./ShortcutPicker.vue";

vi.mock("@/composables/shared/useUnifiedI18n.js", () => ({
  useUnifiedI18n: () => ({ t: () => "" }),
}));

const press = (type, key, mods = {}) => {
  window.dispatchEvent(
    new KeyboardEvent(type, {
      key,
      ctrlKey: !!mods.ctrl,
      shiftKey: !!mods.shift,
      altKey: !!mods.alt,
      metaKey: !!mods.meta,
      bubbles: true,
      cancelable: true,
    }),
  );
};

const startRecording = async () => {
  const wrapper = mount(ShortcutPicker, {
    props: { modelValue: "" },
    attachTo: document.body,
  });
  await wrapper.find(".shortcut-button").trigger("click");
  return wrapper;
};

const confirm = async (wrapper) => {
  await wrapper.vm.$nextTick();
  await wrapper.find(".action-btn.confirm").trigger("click");
  return wrapper.emitted("update:modelValue")?.at(-1)?.[0];
};

describe("ShortcutPicker", () => {
  let wrapper;

  afterEach(() => {
    wrapper?.unmount();
  });

  it("keeps Ctrl+Shift+K when Shift is released before Ctrl", async () => {
    wrapper = await startRecording();

    press("keydown", "Control", { ctrl: true });
    press("keydown", "Shift", { ctrl: true, shift: true });
    press("keydown", "k", { ctrl: true, shift: true });
    press("keyup", "k", { ctrl: true, shift: true });
    press("keyup", "Shift", { ctrl: true });
    press("keyup", "Control");

    expect(await confirm(wrapper)).toBe("Ctrl+Shift+K");
  });

  it("keeps Ctrl+Shift+K when Ctrl is released before Shift", async () => {
    wrapper = await startRecording();

    press("keydown", "Control", { ctrl: true });
    press("keydown", "Shift", { ctrl: true, shift: true });
    press("keydown", "k", { ctrl: true, shift: true });
    press("keyup", "Control", { shift: true });
    press("keyup", "k", { shift: true });
    press("keyup", "Shift");

    expect(await confirm(wrapper)).toBe("Ctrl+Shift+K");
  });

  it("replaces the recorded chord when a new combination is pressed", async () => {
    wrapper = await startRecording();

    press("keydown", "k", { ctrl: true, shift: true });
    press("keyup", "k", { ctrl: true, shift: true });
    press("keyup", "Shift", { ctrl: true });
    press("keydown", "j", { ctrl: true });
    press("keyup", "j", { ctrl: true });
    press("keyup", "Control");

    expect(await confirm(wrapper)).toBe("Ctrl+J");
  });

  it("shows only the modifiers still held before a key is pressed", async () => {
    wrapper = await startRecording();

    press("keydown", "Control", { ctrl: true });
    press("keydown", "Shift", { ctrl: true, shift: true });
    press("keyup", "Shift", { ctrl: true });
    await wrapper.vm.$nextTick();

    const keys = wrapper.findAll(".kbd-key").map((k) => k.text());
    expect(keys).toEqual(["Ctrl"]);
  });
});
