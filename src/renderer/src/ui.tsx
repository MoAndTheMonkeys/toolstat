// Small shared pieces: icons, notes, change badges, glyphs and colours.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { familyColor, familyOf, forTheme, HARNESS, modelShades, projectColor, type ColorOverrides } from "@shared/colors";
import { UNATTRIBUTED, OTHER } from "@shared/query";
import { TOOL_IDS, TOOL_NAMES, type Dim, type ToolId } from "@shared/types";

/** Key names as this computer labels them: a Mac has Option and Cmd, and its own full-screen key. */
export const MAC = navigator.userAgent.includes("Macintosh");
export const KEY = MAC ? { alt: "Option", mod: "Cmd", full: "Ctrl+Cmd+F" } : { alt: "Alt", mod: "Ctrl", full: "F11" };

const svg = (children: ReactNode, cls?: string) => (
  <svg className={cls} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

export const Icon = {
  info: svg(<><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v4M8 4.8v.2" /></>, "i"),
  warn: svg(<><path d="M8 1.8l6.5 12H1.5z" /><path d="M8 6.3v3.6M8 11.8v.2" /></>, "i"),
  limits: svg(<><path d="M2.5 11a5.5 5.5 0 1 1 11 0" /><path d="M8 11l2.6-3" /></>),
  settings: svg(<><circle cx="8" cy="8" r="2" /><path d="M6.4 3.37L6.76 1.62H9.24L9.6 3.37A4.9 4.9 0 0 1 11.21 4.3L12.91 3.74L14.15 5.88L12.81 7.07A4.9 4.9 0 0 1 12.81 8.93L14.15 10.12L12.91 12.26L11.21 11.7A4.9 4.9 0 0 1 9.6 12.63L9.24 14.38H6.76L6.4 12.63A4.9 4.9 0 0 1 4.79 11.7L3.09 12.26L1.85 10.12L3.19 8.93A4.9 4.9 0 0 1 3.19 7.07L1.85 5.88L3.09 3.74L4.79 4.3A4.9 4.9 0 0 1 6.4 3.37Z" /></>),
  refresh: svg(<><path d="M13.5 8A5.5 5.5 0 0 1 3.6 11.4M2.5 8A5.5 5.5 0 0 1 12.4 4.6" /><path d="M12.6 2v2.8H9.8M3.4 14v-2.8h2.8" /></>),
  focus: svg(<><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" /><path d="M2.5 2.5l11 11" /></>),
  full: svg(<><path d="M6 2H2v4M10 2h4v4M14 10v4h-4M2 10v4h4" /></>),
  plus: svg(<path d="M8 3v10M3 8h10" />),
  close: svg(<path d="M4 4l8 8M12 4l-8 8" />),
  drag: svg(<><circle cx="6" cy="4" r=".6" /><circle cx="10" cy="4" r=".6" /><circle cx="6" cy="8" r=".6" /><circle cx="10" cy="8" r=".6" /><circle cx="6" cy="12" r=".6" /><circle cx="10" cy="12" r=".6" /></>),
  more: svg(<><circle cx="3.5" cy="8" r=".7" /><circle cx="8" cy="8" r=".7" /><circle cx="12.5" cy="8" r=".7" /></>),
  brand: (
    <svg viewBox="64 64 384 384" aria-hidden="true"><path d="M111 276 202 188 275 239 372 136" fill="none" stroke="currentColor" strokeWidth="46" strokeLinecap="round" strokeLinejoin="round" /><circle cx="372" cy="136" r="44" fill="currentColor" /><path fill="var(--brand-hill)" d="M96 360 207 257 282 309 416 193V360Q416 396 380 396H132Q96 396 96 360Z" /></svg>
  ),
};

const ARROW_STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Arrow keys move the choice in a radio group of buttons, as in a native one; give the checked button the only tab stop. */
export const radioKeys = <T,>(items: T[], current: number, choose: (item: T) => void) => (e: ReactKeyboardEvent<HTMLElement>) => {
  const step = ARROW_STEP[e.key];
  if (!step) return;
  e.preventDefault();
  const i = (current + step + items.length) % items.length;
  choose(items[i]);
  (e.currentTarget.children[i] as HTMLElement | undefined)?.focus();
};

export function Note({ warn, bad, children }: { warn?: boolean; bad?: boolean; children: ReactNode }) {
  return (
    <div className={`note ${warn ? "warn" : ""} ${bad ? "bad" : ""}`} role={warn || bad ? "status" : undefined}>
      {warn || bad ? Icon.warn : Icon.info}
      <div style={{ flex: 1 }}>{children}</div>
    </div>
  );
}

const LOGOS = import.meta.glob<string>("./logos/*.svg", { query: "?raw", import: "default", eager: true });
export const TOOL_COLOR = Object.fromEntries(TOOL_IDS.map((t) => [t, `var(--c-${t})`])) as Record<ToolId, string>;

/** The tool's own logo (logos/README.md), from files bundled with the app. Each copy names its own gradients and masks: a name shared with a copy on a hidden page draws nothing. */
export function Glyph({ tool }: { tool: ToolId }) {
  const own = useId(), logo = useMemo(() => LOGOS[`./logos/${tool}.svg`].replace(/(\bid="|url\(#|href="#)([^")]+)/g, `$1$2${own}`), [tool, own]);
  return <span className="glyph" aria-hidden="true" title={TOOL_NAMES[tool]} dangerouslySetInnerHTML={{ __html: logo }} />;
}

/** Fixed colours (shared/colors.ts), given every model of the history with its tool, in the order they first appeared. */
export function buildColors(models: ReadonlyMap<string, ToolId>, overrides: ColorOverrides, theme: "light" | "dark"): (dim: Dim, key: string) => string {
  const shades = modelShades([...models].map(([m, t]) => [m, familyOf(m, HARNESS.has(t) ? undefined : t)] as const), overrides, theme);
  return (dim, key) => key === OTHER || key === UNATTRIBUTED || key === "unknown" ? GREY
    : dim === "model" ? shades.get(key) ?? forTheme(familyColor(familyOf(key), overrides), theme)
    : forTheme(dim === "tool" ? familyColor(key as ToolId, overrides) : projectColor(key, overrides), theme);
}
const GREY = "var(--s7)";

export function fmtDuration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export function fmtAgo(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/**
 * A modal dialog: focus moves in, Tab stays inside, Escape closes, and focus returns to what opened it.
 */
export function Dialog({ title, onClose, children, wide, returnFocus }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; returnFocus?: () => HTMLElement | null }) {
  const box = useRef<HTMLDivElement>(null);
  // Read during the first render: by the time effects run, an autofocused field inside has taken focus.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const el = box.current!;
    const focusables = () => [...el.querySelectorAll<HTMLElement>("button, input, select, textarea, [href], [tabindex]:not([tabindex='-1'])")].filter((x) => !x.hasAttribute("disabled"));
    (el.querySelector<HTMLElement>("[autofocus], input") ?? focusables()[0] ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      if (e.key !== "Tab") return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    // Focus goes back to the control that opened the dialog; if the dialog removed it (a deleted view's
    // Edit button), to the caller's fallback once the page has re-rendered.
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected && opener !== document.body) opener.focus();
      else setTimeout(() => (opener?.isConnected && opener !== document.body ? opener : returnFocus?.())?.focus(), 0);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="dlg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`dbox${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} ref={box} tabIndex={-1}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
