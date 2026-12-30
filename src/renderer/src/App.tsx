import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { familyColor } from "@shared/colors";
import { addDashboard, FULL_MESSAGE, isFull, newDashboard, newId, STARTERS, type Dashboard, type GroupDim } from "@shared/dashboards";
import { seenIn } from "@shared/dashdata";
import { priceLookup } from "@shared/pricing";
import { projectNamer } from "@shared/projects";
import { fmtCount, OTHER, UNATTRIBUTED } from "@shared/query";
import { rescanMessage } from "@shared/refresh";
import { resolveTheme, TOOL_IDS, TOOL_NAMES, type AppSnapshot, type LimitSourceId, type Settings, type ToolId, type UpdateState } from "@shared/types";
import { api, useSnapshot } from "./app-state";
import { DashboardView } from "./dash/Dashboard";
import { Onboarding } from "./Folders";
import { Guard } from "./Guard";
import { useProjectIconLoader } from "./icons";
import { buildColors, Dialog, Icon, KEY, MAC, radioKeys } from "./ui";
import { LimitsView } from "./views/Limits";
import { SettingsView } from "./views/Settings";

type Page = "limits" | "settings" | string; // a dashboard id otherwise

/** Theme, background, density, motion and provider colours, applied to the page root. */
function useLook(s: Settings | undefined): "light" | "dark" {
  const [sysDark, setSysDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [sysReduce, setSysReduce] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)"), mr = window.matchMedia("(prefers-reduced-motion: reduce)");
    const a = () => setSysDark(mq.matches), b = () => setSysReduce(mr.matches);
    mq.addEventListener("change", a); mr.addEventListener("change", b);
    return () => { mq.removeEventListener("change", a); mr.removeEventListener("change", b); };
  }, [s?.theme]);
  // An explicit Light or Dark choice is applied from the saved setting itself.
  const theme = resolveTheme(s?.theme ?? "system", sysDark);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.background = s?.background ?? "gradient";
    root.dataset.density = s?.density ?? "comfortable";
    root.dataset.motion = s?.motion === "reduced" || (s?.motion !== "full" && sysReduce) ? "reduced" : "full";
    for (const f of TOOL_IDS) root.style.setProperty(`--c-${f}`, familyColor(f, s?.colors));
  }, [theme, s?.background, s?.density, s?.motion, s?.colors, sysReduce]);
  return theme;
}

/** A clock that moves every `stepMs` while the window shows, or at once when asked (after a read the person asked for). */
function useNow(stepMs: number): [number, () => void] {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const move = () => { if (!document.hidden) setNow(Date.now()); }, t = setInterval(move, stepMs);
    document.addEventListener("visibilitychange", move);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", move); };
  }, [stepMs]);
  return [now, () => setNow(Date.now())];
}

export function App() {
  const snap = useSnapshot();
  useLook(snap?.settings);
  if (!snap) return <div className="boot">{Icon.brand}</div>;
  return snap.settings.folders === null
    ? <Onboarding snap={snap} done={async (patch) => { await api.setSettings(patch); }} />
    : <Shell snap={snap} />;
}

/** A field that takes typed characters; checkboxes, buttons and colour pickers do not, so keys still work there. */
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "SELECT"
  || (t instanceof HTMLInputElement && ["text", "password", "search", "email", "url", "number", "tel"].includes(t.type)));
/** A held Enter's repeats would press whatever takes focus next, such as New after a dialog's Save closes it. */
export const isHeldEnter = (e: Pick<KeyboardEvent, "key" | "repeat" | "target">) => e.key === "Enter" && e.repeat && !isTyping(e.target);

function Shell({ snap }: { snap: AppSnapshot }) {
  const [dashboards, setDashboards] = useState<Dashboard[]>(snap.dashboards);
  const firstPage = () => { const l = snap.settings.lastPage; return l === "settings" || l === "limits" || dashboards.some((d) => d.id === l) ? l! : "limits"; };
  const [page, setPageRaw] = useState<Page>(firstPage);
  const [focusOn, setFocus] = useState(false);
  // Full screen shows only the panels: every bar and menu goes, with no reveal at the edge.
  const full = snap.fullScreen;
  const focus = focusOn || full;
  const [peek, setPeek] = useState(false);
  const [dialog, setDialog] = useState<{ mode: "new" | "rename"; id?: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [capDialog, setCapDialog] = useState(false);
  const [later, setLater] = useState(false);
  const [toastMsg, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<Dashboard[] | null>(null);
  const [tick, advanceNow] = useNow(30_000);
  // The clock moves with new history in the same render, so a live update draws the board once.
  const now = useMemo(() => Date.now(), [tick, snap.records]);
  const theme = useLook(snap.settings);

  const toast = (m: string) => { setToast(m); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(null), 3500); };
  const flush = () => { if (pending.current) { const d = pending.current; pending.current = null; clearTimeout(saveTimer.current); api.saveDashboards(d).catch(() => toast("Couldn't save dashboards on this computer. Your changes stay until you close Toolstat.")); } };
  // The page holds the dashboards; each change is written shortly after, so dragging through options is one save.
  const commit = (next: Dashboard[]) => {
    setDashboards(next);
    pending.current = next;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 400);
  };
  // Closing the window sends the last change at once; the main process waits for that write before quitting.
  useEffect(() => { window.addEventListener("beforeunload", flush); return () => window.removeEventListener("beforeunload", flush); }); // eslint-disable-line react-hooks/exhaustive-deps

  const setPage = (p: Page, announce = false) => {
    setPageRaw(p);
    void api.setSettings({ lastPage: p }).catch(() => {});
    if (announce && focus) toast(p === "limits" ? "Limits" : p === "settings" ? "Settings" : dashboards.find((d) => d.id === p)?.name ?? "");
  };
  const add = (d: Dashboard) => {
    const next = addDashboard(dashboards, d);
    if (next) { commit(next); setPage(d.id); } else setCapDialog(true);
    return !!next;
  };
  const pages: Page[] = ["limits", ...dashboards.slice(0, 8).map((d) => d.id)];

  // Keys: 1 to 9 outside text fields, Alt+1 to 9
  // anywhere (never AltGr, which types characters on many layouts), Ctrl+Tab to cycle, Ctrl+, (Cmd+, on a Mac) for Settings,
  // F11 full screen, F focus mode, Esc leaves a field first and focus mode after.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isHeldEnter(e)) { e.preventDefault(); return; }
      if (e.defaultPrevented || document.querySelector(".dlg")) return;
      const typing = isTyping(e.target);
      const digit = /^(Digit|Numpad)([1-9])$/.exec(e.code)?.[2];
      const altGr = e.getModifierState("AltGraph") || (e.ctrlKey && e.altKey);
      if (digit && !altGr && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.altKey || !typing)) {
        const p = pages[Number(digit) - 1];
        if (p) { e.preventDefault(); setPage(p, true); }
        return;
      }
      if (e.key === "Tab" && e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const all = [...pages, "settings"], i = Math.max(0, all.indexOf(page));
        setPage(all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length], true);
        return;
      }
      if (e.key === "," && (MAC ? e.metaKey : e.ctrlKey)) { e.preventDefault(); setPage("settings", true); return; }
      if (e.key === "F11") { e.preventDefault(); void api.setFullScreen(); return; }
      if (typing) { if (e.key === "Escape") (e.target as HTMLElement).blur(); return; }
      if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); setFocus((f) => !f); return; }
      if (e.key === "Escape") {
        const open = [...document.querySelectorAll<HTMLDetailsElement>("details[open]")].find((d) => d.checkVisibility());
        if (open) { open.open = false; return; }
        if (full) void api.setFullScreen(false);
        else if (focus) setFocus(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A menu closes when you click outside it; left open, it hid and reappeared as the mouse crossed its widget.
  useEffect(() => {
    const down = (e: PointerEvent) => document.querySelectorAll<HTMLDetailsElement>("details.menu[open]").forEach((d) => { if (!d.contains(e.target as Node)) d.open = false; });
    window.addEventListener("pointerdown", down);
    return () => window.removeEventListener("pointerdown", down);
  }, []);

  // Diagnostics: the page's own errors go to the local log.
  useEffect(() => {
    const err = (e: ErrorEvent) => api.log("error", "error", { message: e.message, at: `${e.filename}:${e.lineno}` });
    const rej = (e: PromiseRejectionEvent) => api.log("error", "unhandled-rejection", { message: String(e.reason?.stack ?? e.reason) });
    window.addEventListener("error", err); window.addEventListener("unhandledrejection", rej);
    return () => { window.removeEventListener("error", err); window.removeEventListener("unhandledrejection", rej); };
  }, []);

  const price = useMemo(() => priceLookup(snap.prices), [snap.prices]);
  const [see] = useState(seenIn), seen = see(snap.records);
  const color = useMemo(() => buildColors(seen.models, snap.settings.colors, theme), [seen, snap.settings.colors, theme]);
  useProjectIconLoader(seen.projects, snap.settings.projectIcons);
  const projName = useMemo(() => projectNamer(seen.projects, snap.projectRepos), [seen, snap.projectRepos]);
  const name = useCallback((g: GroupDim, key: string) => key === OTHER ? "Other" : key === UNATTRIBUTED ? "No project recorded" : g === "tool" ? TOOL_NAMES[key as ToolId] ?? key : g === "project" ? projName(key) : key, [projName]);

  const current = dashboards.find((d) => d.id === page) ?? null;
  const h = snap.history;
  const rescan = async () => { const r = await api.rescan(); advanceNow(); return r; };
  const refreshLimits = (s?: LimitSourceId) => void api.refreshLimits(s).then((res) => {
    const r = Object.values(res).find((x) => !x.started);
    if (r && Object.values(res).every((x) => !x.started)) toast(r.retryInMs ? `${r.reason} Available again in ${Math.ceil(r.retryInMs / 1000)}s.` : r.reason ?? "A check is already running.");
  });

  const tab = (p: Page, i: number, label: string, icon?: React.ReactNode) => (
    <button key={p} className="tab" aria-current={page === p ? "page" : undefined} onClick={() => setPage(p)} title={`${label} · ${i + 1} or ${KEY.alt}+${i + 1}`}>
      <span className="kbd" aria-hidden="true">{i + 1}</span>{icon}<span className="tlabel">{label}</span>
    </button>
  );

  return (
    <div className={`shell ${focus ? "focusmode" : ""} ${peek && !full ? "peek" : ""}`}>
      {snap.simulation && <div className="sim" role="note"><b>Test mode.</b> {snap.simulation}. Readings from stand-in tools are not live evidence.</div>}
      {!focus && !later && snap.update.version && <UpdateBar u={snap.update} later={() => setLater(true)} />}
      <main className="content" key={page}><Guard>
        {current && (
          <DashboardView d={current} set={(d) => commit(dashboards.map((x) => (x.id === d.id ? { ...d, updatedAt: Date.now() } : x)))}
            snap={snap} records={snap.records} now={now} price={price} name={name} color={color} focus={focus}
            onRename={() => setDialog({ mode: "rename", id: current.id })}
            onDuplicate={() => { const copy = { ...structuredClone(current), id: newId("d"), name: `${current.name} copy`.slice(0, 60) }; if (add(copy)) toast(`Made "${copy.name}".`); }}
            onDelete={dashboards.length > 1 ? () => setConfirmDelete(current.id) : null} />
        )}
        {page === "limits" && <div className={`page wide ${focus ? "focus" : ""}`}>{!focus && <h1>Limits</h1>}<LimitsView snap={snap} now={now} refresh={refreshLimits} name={name} color={color} /></div>}
        {page === "settings" && <div className="page"><h1>Settings</h1><SettingsView snap={snap} toast={toast} rescan={rescan} name={name} color={color} /></div>}
      </Guard></main>

      {focus && !full && <div className="peekzone" onPointerEnter={() => setPeek(true)} aria-hidden="true" />}
      <nav className="bar" aria-label="Pages" onPointerLeave={() => setPeek(false)}>
        <button className="home" onClick={() => setPage("limits")} title="Go to Limits">{Icon.brand}<b>Toolstat</b></button>
        <div className="tabs">
          {tab("limits", 0, "Limits", Icon.limits)}
          {dashboards.slice(0, 8).map((d, i) => tab(d.id, i + 1, d.name))}
          {dashboards.slice(8).map((d) => <button key={d.id} className="tab" aria-current={page === d.id ? "page" : undefined} onClick={() => setPage(d.id)}><span className="tlabel">{d.name}</span></button>)}
          <button className="tab add" onClick={() => (isFull(dashboards) ? setCapDialog(true) : setDialog({ mode: "new" }))} title="New dashboard">{Icon.plus}<span className="tlabel">New</span></button>
        </div>
        <div className="grow" />
        <span className="status faint">{h.scanning ? `Reading history ${h.filesDone}/${h.filesTotal}` : `${fmtCount(snap.records.length)} responses`}</span>
        <button className={`icon ${h.scanning ? "spin" : ""}`} title="Read new history now" aria-label="Read new history now" onClick={async () => { const r = await rescan(); toast(rescanMessage(r.change, r.errors, r.saveError)); }}>{Icon.refresh}</button>
        <button className="icon" aria-pressed={focusOn} title="Focus mode: hide every control · F" aria-label="Focus mode" onClick={() => setFocus(!focusOn)}>{Icon.focus}</button>
        <button className="icon" aria-pressed={snap.fullScreen} title={`Full screen · ${KEY.full}`} aria-label="Full screen" onClick={() => void api.setFullScreen()}>{Icon.full}</button>
        <button className="icon" aria-current={page === "settings" ? "page" : undefined} title={`Settings · ${KEY.mod}+,`} aria-label="Settings" onClick={() => setPage("settings")}>{Icon.settings}</button>
      </nav>

      {dialog && <NameDialog title={dialog.mode === "new" ? "New dashboard" : "Rename dashboard"} initial={dialog.mode === "rename" ? dashboards.find((d) => d.id === dialog.id)?.name ?? "" : ""}
        taken={dashboards.filter((d) => d.id !== dialog.id).map((d) => d.name.toLowerCase())} onClose={() => setDialog(null)}
        starters={dialog.mode === "new" ? STARTERS : undefined}
        onSave={(n, from) => {
          if (dialog.mode === "new") add(newDashboard(n, from));
          else commit(dashboards.map((d) => (d.id === dialog.id ? { ...d, name: n, updatedAt: Date.now() } : d)));
          setDialog(null);
        }} />}
      {confirmDelete && (
        <Dialog title="Delete dashboard" onClose={() => setConfirmDelete(null)}>
          <p>Delete "{dashboards.find((d) => d.id === confirmDelete)?.name}"? Its charts and selection go with it. Your usage history is not affected.</p>
          <div className="dact"><button className="btn ghost" onClick={() => setConfirmDelete(null)}>Keep it</button>
            <button className="btn primary" onClick={() => { const next = dashboards.filter((d) => d.id !== confirmDelete); commit(next); setPage(next[0].id); setConfirmDelete(null); }}>Delete</button></div>
        </Dialog>
      )}
      {capDialog && (
        <Dialog title="Dashboard limit" onClose={() => setCapDialog(false)}>
          <p>{FULL_MESSAGE}</p>
          <div className="dact"><button className="btn primary" onClick={() => setCapDialog(false)}>Close</button></div>
        </Dialog>
      )}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}

/** Asks the person to press Update; Later hides it until the next start. */
export function UpdateBar({ u, later }: { u: UpdateState; later: () => void }) {
  const busy = u.phase === "downloading" ? `Downloading Toolstat ${u.version}… ${u.percent}%` : u.phase === "installing" ? `Installing Toolstat ${u.version}. It closes and opens again by itself.` : null;
  return (
    <div className="upbar" role="status">
      <span className="uptext">{busy ?? <><b>Toolstat {u.version} is ready.</b> {u.problem ?? u.note}</>}</span>
      {!busy && <>
        <button className="btn primary" onClick={() => void api.installUpdate()}>{u.problem ? "Try again" : "Update"}</button>
        {u.problem && u.page && <a className="btn" href={u.page} target="_blank" rel="noreferrer">Download page</a>}
        <button className="btn ghost" onClick={later}>Later</button>
      </>}
    </div>
  );
}

type StarterCard = { id: string | null; name: string; description: string };
const EMPTY_CARD: StarterCard = { id: null, name: "Empty", description: "No charts yet: add your own with Add chart." };

export function NameDialog({ title, initial, taken, starters, onSave, onClose }: { title: string; initial: string; taken: string[]; starters?: StarterCard[]; onSave: (n: string, starter: string | null) => void; onClose: () => void }) {
  const [n, setN] = useState(initial);
  const [from, setFrom] = useState(EMPTY_CARD);
  const clash = taken.includes(n.trim().toLowerCase());
  const ok = !!n.trim() && !clash;
  const cards = starters && [EMPTY_CARD, ...starters];
  const suggestedName = (c: StarterCard) => (c.id ? c.name : "");
  const pick = (c: StarterCard) => { if (n.trim() === suggestedName(from)) setN(suggestedName(c)); setFrom(c); };
  // Saved when Enter is released, like a click: saving on keydown let the same key press the button focus returns to.
  const pressed = useRef(false);
  return (
    <Dialog title={title} onClose={onClose} wide={!!cards}>
      <label className="f">Name
        <input className="s" autoFocus maxLength={60} value={n} onChange={(e) => setN(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) { pressed.current = false; return; } // the IME's Enter confirms text
            if (e.key === "Enter") { e.preventDefault(); if (!e.repeat) pressed.current = true; }
          }}
          onKeyUp={(e) => { if (e.key !== "Enter") return; if (pressed.current && ok) onSave(n.trim(), from.id); pressed.current = false; }}
          placeholder="For example: Client work this month" />
      </label>
      {clash && <div className="faint" role="alert">A dashboard with that name already exists.</div>}
      {cards && <>
        <div className="eyebrow">Start from</div>
        <div className="obstarters" role="radiogroup" aria-label="Start from" onKeyDown={radioKeys(cards, cards.findIndex((c) => c.id === from.id), pick)}>
          {cards.map((c) => <button key={c.id ?? ""} role="radio" aria-checked={from.id === c.id} tabIndex={from.id === c.id ? 0 : -1} className={`obstarter ${from.id === c.id ? "on" : ""}`} onClick={() => pick(c)}><b>{c.name}</b><span>{c.description}</span></button>)}
        </div>
      </>}
      <div className="dact"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!ok} onClick={() => onSave(n.trim(), from.id)}>Save</button></div>
    </Dialog>
  );
}
