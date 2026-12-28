import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
class FakeElement { tagName = "BUTTON"; isContentEditable = false; }
class FakeInput extends FakeElement { tagName = "INPUT"; type = "text"; }
Object.assign(globalThis, { window: { toolstat: {} }, HTMLElement: FakeElement, HTMLInputElement: FakeInput });
const { NameDialog, isHeldEnter } = await import("../src/renderer/src/App");
const { STARTERS } = await import("../src/shared/dashboards");
const { radioKeys } = await import("../src/renderer/src/ui");

type Props = Parameters<typeof NameDialog>[0];
type Key = (e: { key: string; repeat: boolean; keyCode: number; nativeEvent: { isComposing: boolean }; preventDefault: () => void }) => void;
const props = (p: Partial<Props>): Props => ({ title: "New dashboard", initial: "", taken: [], onSave: vi.fn(), onClose: vi.fn(), ...p });
const EVENTS = {
  down: { repeat: false, keyCode: 13, isComposing: false },
  repeat: { repeat: true, keyCode: 13, isComposing: false },
  up: { repeat: false, keyCode: 13, isComposing: false },
  composing: { repeat: false, keyCode: 13, isComposing: true },
  ime229: { repeat: false, keyCode: 229, isComposing: false },
};

function enter(p: Props, ...events: (keyof typeof EVENTS)[]) {
  let dialog: ReactElement | undefined;
  renderToStaticMarkup(createElement(() => { dialog = NameDialog(p); return null; }));
  const find = (n: ReactNode): ReactElement<{ onKeyDown: Key; onKeyUp: Key }> | undefined => {
    if (Array.isArray(n)) return n.map(find).find(Boolean);
    if (!isValidElement<{ children?: ReactNode }>(n)) return undefined;
    return n.type === "input" ? (n as ReactElement<{ onKeyDown: Key; onKeyUp: Key }>) : find(n.props.children);
  };
  const field = find(dialog)!;
  let pressesLeft = 0;
  for (const ev of events) {
    let consumed = false;
    const { repeat, keyCode, isComposing } = EVENTS[ev];
    field.props[ev === "up" ? "onKeyUp" : "onKeyDown"]({ key: "Enter", repeat, keyCode, nativeEvent: { isComposing }, preventDefault: () => { consumed = true; } });
    if (ev !== "up" && !consumed) pressesLeft++;
  }
  return { saved: vi.mocked(p.onSave).mock.calls, pressesLeft };
}

describe("name dialog: Enter", () => {
  it("saves a new dashboard once and consumes the key, so it cannot press New after the dialog closes", () => {
    expect(enter(props({ initial: "  Client work  " }), "down", "up")).toEqual({ saved: [["Client work", null]], pressesLeft: 0 });
  });

  it("renames once and consumes the key, so it cannot press the title that opened the dialog", () => {
    expect(enter(props({ title: "Rename dashboard", initial: "Overview", taken: ["live"] }), "down", "up")).toEqual({ saved: [["Overview", null]], pressesLeft: 0 });
  });

  it("saves once when Enter is held, and only on release, so no repeat reaches New", () => {
    expect(enter(props({ initial: "Held" }), "down", "repeat", "repeat", "repeat")).toEqual({ saved: [], pressesLeft: 0 });
    expect(enter(props({ initial: "Held" }), "down", "repeat", "repeat", "repeat", "up")).toEqual({ saved: [["Held", null]], pressesLeft: 0 });
  });

  it("does not save on an Enter held down from the button that opened the dialog", () => {
    expect(enter(props({ title: "Rename dashboard", initial: "Overview" }), "repeat", "repeat", "up")).toEqual({ saved: [], pressesLeft: 0 });
  });

  it("saves nothing for an empty or taken name", () => {
    expect(enter(props({ initial: "   " }), "down", "up").saved).toEqual([]);
    expect(enter(props({ initial: "Live", taken: ["live"] }), "down", "up").saved).toEqual([]);
  });

  it("leaves an Enter that commits an IME composition to the IME, and its keyup does not save", () => {
    expect(enter(props({ initial: "W2 IMEかか" }), "composing", "up")).toEqual({ saved: [], pressesLeft: 1 });
    expect(enter(props({ initial: "W2 IMEかか" }), "ime229", "up")).toEqual({ saved: [], pressesLeft: 1 });
  });

  it("does not save when a composition ends after a press whose release went elsewhere", () => {
    expect(enter(props({ initial: "W2 IMEかか" }), "down", "composing", "up").saved).toEqual([]);
    expect(enter(props({ initial: "W2 IMEかか" }), "down", "ime229", "up").saved).toEqual([]);
  });
});

describe("held Enter outside a text field", () => {
  it("is ignored, so a repeat cannot press New after Save closes the dialog", () => {
    expect(isHeldEnter({ key: "Enter", repeat: true, target: new FakeElement() as unknown as EventTarget })).toBe(true);
  });

  it("leaves the first press and a held Enter in a text field alone", () => {
    expect(isHeldEnter({ key: "Enter", repeat: false, target: new FakeElement() as unknown as EventTarget })).toBe(false);
    expect(isHeldEnter({ key: "Enter", repeat: true, target: new FakeInput() as unknown as EventTarget })).toBe(false);
  });
});

describe("name dialog: Start from", () => {
  type Radio = ReactElement<{ role?: string; "aria-checked"?: boolean; children?: ReactNode }>;
  function radios(p: Props) {
    let dialog: ReactElement | undefined;
    renderToStaticMarkup(createElement(() => { dialog = NameDialog(p); return null; }));
    const found: Radio[] = [];
    const walk = (n: ReactNode): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!isValidElement<Radio["props"]>(n)) return;
      if (n.props.role === "radio") found.push(n as Radio);
      walk(n.props.children);
    };
    walk(dialog);
    return found.map((r) => ({ name: ((r.props.children as ReactElement<{ children: string }>[])[0]).props.children, checked: r.props["aria-checked"] }));
  }

  it("New offers Empty first, picked, then every starter including Wide", () => {
    const shown = radios(props({ starters: STARTERS }));
    expect(shown.map((r) => r.name)).toEqual(["Empty", ...STARTERS.map((s) => s.name)]);
    expect(shown.map((r) => r.name)).toContain("Wide");
    expect(shown.map((r) => r.checked)).toEqual([true, ...STARTERS.map(() => false)]);
  });

  it("New saved without a pick makes an empty board", () => {
    expect(enter(props({ initial: "Mine", starters: STARTERS }), "down", "up").saved).toEqual([["Mine", null]]);
  });

  it("arrow keys move the pick and focus through the cards, wrapping at the ends", () => {
    const cards = ["Empty", "Live", "Wide"].map((name) => ({ name, focus: vi.fn() }));
    const press = (key: string, current: number) => {
      const choose = vi.fn();
      let prevented = false;
      radioKeys(cards, current, choose)({ key, preventDefault: () => { prevented = true; }, currentTarget: { children: cards } } as never);
      return { chose: choose.mock.calls.map(([c]) => c.name), prevented };
    };
    expect(press("ArrowRight", 0)).toEqual({ chose: ["Live"], prevented: true });
    expect(press("ArrowDown", 2)).toEqual({ chose: ["Empty"], prevented: true });
    expect(press("ArrowLeft", 0)).toEqual({ chose: ["Wide"], prevented: true });
    expect(cards[2].focus).toHaveBeenCalled();
    expect(press("Tab", 0)).toEqual({ chose: [], prevented: false });
  });

  it("Rename offers no starters", () => {
    expect(radios(props({ title: "Rename dashboard", initial: "Overview" }))).toEqual([]);
  });
});
