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
    <svg className="logo" viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="112" fill="#11131B" /><path fill="#70AFFF" fillRule="evenodd" d="M126.29 382.04L127.16 381.28L127.80 380.85C128.58 380.00 129.30 379.09 129.96 378.15C130.32 377.32 130.68 376.49 131.04 375.66C131.27 374.52 131.45 373.37 131.58 372.21C131.50 370.66 131.21 369.14 130.72 367.67C117.48 340.34 113.57 309.42 119.60 279.65C123.32 260.94 130.89 243.21 141.84 227.60C148.36 218.26 155.98 209.74 164.52 202.22C184.72 184.65 209.54 173.26 236.02 169.38C240.40 168.86 244.79 168.42 249.20 168.09C253.51 167.91 257.84 167.91 262.16 168.09C266.07 168.14 269.76 166.23 271.98 163.01L292.40 134.07C294.36 131.11 294.99 127.47 294.12 124.02C293.14 120.76 290.83 118.05 287.75 116.57L286.35 115.92C281.64 115.02 276.88 114.41 272.09 114.09C226.52 110.31 181.09 122.74 143.79 149.19C135.32 155.30 127.31 162.01 119.81 169.28C111.84 177.33 104.51 186.00 97.89 195.20C92.44 202.83 87.60 210.89 83.42 219.28L80.82 224.36L76.29 234.72L72.40 245.31L70.67 250.71L67.65 261.62L65.60 271.55C55.98 273.93 47.75 280.14 42.81 288.72C40.14 293.24 38.52 298.30 38.06 303.52C37.50 309.12 38.24 314.77 40.22 320.04C40.82 321.96 41.70 323.77 42.81 325.44C44.94 329.30 47.80 332.71 51.23 335.49C53.73 337.54 56.49 339.25 59.44 340.56L60.52 341.10L62.79 341.86L65.60 342.72C68.25 356.86 72.45 370.66 78.12 383.87C79.55 387.11 81.06 390.32 82.66 393.48C84.12 396.11 86.57 398.05 89.46 398.88C92.61 399.89 96.03 399.50 98.86 397.80L126.29 382.04ZM386.14 164.20L383.87 164.63L223.71 220.79C203.75 228.26 186.99 242.42 176.30 260.86C170.27 271.35 166.31 282.90 164.63 294.88C163.62 303.02 163.62 311.26 164.63 319.40L165.60 325.34L166.25 327.82C167.09 331.76 168.25 335.62 169.71 339.38C171.48 344.24 173.68 348.94 176.30 353.42L177.59 355.58C185.13 367.72 195.36 377.96 207.51 385.49L212.69 388.52C218.83 391.68 225.27 394.21 231.92 396.08C273.29 407.26 316.92 388.46 337.22 350.72L341.10 342.62L343.16 337.22L398.24 179.97C399.07 177.64 399.14 175.11 398.45 172.73C398.09 171.50 397.55 170.34 396.83 169.28C395.30 167.16 393.15 165.57 390.68 164.74L389.60 164.42C388.45 164.29 387.29 164.22 386.14 164.20ZM320.80 307.30C320.80 343.09 291.79 372.10 256.00 372.10C220.21 372.10 191.20 343.09 191.20 307.30C191.20 271.51 220.21 242.50 256.00 242.50C291.79 242.50 320.80 271.51 320.80 307.30ZM446.40 342.72C465.39 337.98 477.29 319.14 473.40 299.96C471.32 289.17 464.44 279.91 454.72 274.79C452.13 273.29 449.33 272.20 446.40 271.55C445.61 267.27 444.67 263.02 443.60 258.81C441.64 253.01 435.64 249.61 429.66 250.92C427.73 251.35 425.94 252.28 424.48 253.62L397.37 278.90C395.79 280.47 394.67 282.45 394.13 284.62C393.92 285.90 393.84 287.21 393.92 288.51C397.29 313.28 393.89 338.51 384.09 361.52L381.28 367.78L380.63 369.94C380.42 371.74 380.49 373.56 380.85 375.34C381.39 377.05 382.27 378.63 383.44 379.98C384.34 380.89 385.32 381.72 386.36 382.47L413.14 397.80C417.51 400.38 423.04 399.85 426.86 396.51C427.93 395.55 428.85 394.42 429.56 393.16L432.90 386.14L436.58 377.39C438.55 372.45 440.24 367.40 441.65 362.27C443.62 355.86 445.21 349.33 446.40 342.72Z" /><g className="eye"><g className="lid"><path fill="#FFD070" fillRule="evenodd" d="M302.44 295.42C302.44 311.52 289.38 324.58 273.28 324.58C257.18 324.58 244.12 311.52 244.12 295.42C244.12 279.32 257.18 266.26 273.28 266.26C289.38 266.26 302.44 279.32 302.44 295.42Z" /></g></g></svg>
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
