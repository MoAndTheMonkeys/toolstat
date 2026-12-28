import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { FAMILY_NAME, familyColor } from "@shared/colors";
import { DB_TOOLS, formatChangedText, INTERVAL_PRESETS, sourceHealth, TOOL_IDS, TOOL_NAMES, type AppSnapshot, type FormatChange, type SourceHealth, type Background, type ToolAccount, type LimitSourceId, type LimitToolId, type RescanResult, type Settings, type ThemePref, type ToolId, type UpdateState, withKnownFolders } from "@shared/types";
import { hasLimits, TOOLS } from "@shared/tool-table";
import { rescanMessage } from "@shared/refresh";
import { hideWindows, limitHidden, limitLines, sameAccount } from "@shared/limit-rows";
import { fmtDate } from "@shared/query";
import { api } from "../app-state";
import { Glyph, KEY } from "../ui";
import { HubSettings } from "../accounts";
import { FolderList } from "../Folders";
import type { Colorer, Namer } from "../dash/charts";

/** The system scheme. Re-read when the theme setting changes: the media query follows the app's own override. */
function useSystemDark(theme: ThemePref) {
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const h = () => setDark(mq.matches);
    h();
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, [theme]);
  return dark;
}

interface LimitRow { id: string; win: string }
interface LimitLine { source: LimitSourceId; name: string | null; rows: LimitRow[] }
interface LimitGroup { tool: LimitToolId; lines: LimitLine[] }

function limitGroups(snap: AppSnapshot): LimitGroup[] {
  const groups: LimitGroup[] = [];
  for (const l of limitLines(snap, undefined, [])) {
    const g = snap.limits[l.source].lastGood;
    if (g?.state.kind !== "rows" || !g.state.windows.length) continue;
    const line = { source: l.source, name: l.account ?? null, rows: g.state.windows.map((w) => ({ id: w.id, win: w.label })) };
    const last = groups.at(-1);
    if (last?.tool === l.tool) last.lines.push(line);
    else groups.push({ tool: l.tool, lines: [line] });
  }
  // An account turned off as a whole isn't read, so it has one switch, which brings it back.
  for (const a of [...snap.toolAccounts, ...snap.hub.accounts.map((h) => ({ ...h, name: h.name ? `Hub · ${h.name}` : "Hub" }))]) {
    if (!(snap.settings.hiddenLimits ?? []).includes(`${a.source}/*`) || groups.some((g) => g.lines.some((l) => l.source === a.source))) continue;
    const line = { key: a.source, source: a.source, name: a.name === "Main" ? null : a.name, rows: [] }, own = groups.find((g) => g.tool === a.tool);
    if (own) own.lines.push(line);
    else groups.push({ tool: a.tool, lines: [line] });
  }
  return groups;
}

function LimitRows({ groups, hidden, save }: { groups: LimitGroup[]; hidden: string[]; save: (hidden: string[]) => void }) {
  return groups.map((g) => {
    const solo = g.lines.length === 1, label = TOOL_NAMES[g.tool];
    return (
      <div className="lsgroup" key={g.tool}>
        {!solo && <div className="lstool"><Glyph tool={g.tool} />{label}</div>}
        {g.lines.map((l) => {
          const name = l.name ?? (solo ? null : "This computer");
          const rowLabel = (r: LimitRow) => `Show ${label} ${[l.name, r.win].filter(Boolean).join(" · ")}`;
          const ids = l.rows.map((r) => r.id);
          const shown = ids.filter((i) => !limitHidden(hidden, l.source, i)).length;
          const mixed = shown > 0 && shown < ids.length;
          const set = (change: string[], off: boolean) => save(ids.length ? hideWindows(hidden, l.source, ids, change, off) : hidden.filter((k) => k !== `${l.source}/*`));
          return (
            <div className={`lsline${solo ? " solo" : ""}`} key={l.source}>
              <div className="lsname">{solo ? <><Glyph tool={g.tool} />{label}{name && <span className="faint">{name}</span>}</> : name}</div>
              <label className={`switch${mixed ? " mixed" : ""}`}><input type="checkbox" checked={shown > 0} ref={(el) => { if (el) el.indeterminate = mixed; }} onChange={() => set(ids, shown > 0)} aria-label={l.rows.length === 1 ? rowLabel(l.rows[0]) : `Show ${label} ${name ?? ""}`.trim()} /><span /></label>
              {l.rows.length > 1 && (
                <div className="lswins">
                  {l.rows.map((r) => {
                    const on = !limitHidden(hidden, l.source, r.id);
                    return <label key={r.id} className="wchip"><input type="checkbox" checked={on} onChange={() => set([r.id], on)} aria-label={rowLabel(r)} />{r.win}</label>;
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  });
}

function changeDetail(c: FormatChange): string {
  if (c.kind === "unknown") return `Records of a type it doesn't know: ${c.types.join(", ")}.`;
  if (c.kind === "skipped") return `${c.skipped.toLocaleString()} of its newest ${c.lines.toLocaleString()} lines couldn't be read.`;
  if (c.kind === "schema") return `Its database has no ${c.missing}.`;
  if (c.kind === "unreadable") return "Its database couldn't be opened or read. Toolstat tries again at every read.";
  return c.fields.length ? `Its limits reply had these fields: ${c.fields.join(", ")}.` : "Its limits reply had a shape Toolstat doesn't know.";
}

/** A tool's history and format state, with what stopped reading. */
function FormatState({ h, toast }: { h: SourceHealth; toast: (m: string) => void }) {
  const rows = DB_TOOLS.has(h.tool) ? "rows" : "lines";
  const read = h.history && <><br />{`Newest ${h.history.lines.toLocaleString()} ${rows} read`}{h.history.skipped > 0 ? `, ${h.history.skipped.toLocaleString()} skipped` : ""}.</>;
  if (!h.changed) return read ?? null;
  return <>
    {read}
    <div role="status" style={{ marginTop: 8, padding: "8px 10px", borderLeft: "3px solid var(--bad)", color: "var(--text)" }}>
      <div><b>{formatChangedText(h)}</b></div>
      <div>{changeDetail(h.changed)}</div>
      <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
        <button className="btn" onClick={() => void api.copyDiagnostics().then(() => toast("Diagnostics copied. Paste them where you report the problem."), () => toast("Couldn't read the diagnostics."))}>Copy diagnostics</button>
      </span>
    </div>
  </>;
}

const SECTIONS = [
  { id: "limits", name: "Limits" },
  { id: "accounts", name: "Accounts" },
  { id: "look", name: "Appearance" },
  { id: "data", name: "Data" },
  { id: "window", name: "Window and keys" },
  { id: "privacy", name: "Privacy and logs" },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

const updateLine = (u: UpdateState) => (u.phase === "downloading" ? `Downloading ${u.version}… ${u.percent}%` : u.phase === "installing" ? `Installing ${u.version}. Toolstat closes and opens again by itself.`
  : u.problem ?? (u.version ? `${u.version} is ready. ${u.note}` : u.checkedAt ? "This is the newest version." : "Checked at start and once a day."));

export function SettingsView({ snap, toast, rescan, name, color }: { snap: AppSnapshot; toast: (m: string) => void; rescan: () => Promise<RescanResult>; name: Namer; color: Colorer }) {
  const offered = withKnownFolders(snap.settings.folders ?? [], snap.folderCandidates, snap.settings.seenFolders ?? []);
  const [folders, setFolders] = useState(offered.folders);
  const foldersEdited = JSON.stringify(folders) !== JSON.stringify(offered.folders);
  const s = snap.settings;
  const sysDark = useSystemDark(s.theme);
  const [rescanning, setRescanning] = useState(false);
  const [at, setAt] = useState<SectionId>("limits");
  const choose = (id: SectionId) => {
    flushSync(() => setAt(id));
    document.getElementById(`set-${id}`)?.focus({ preventScroll: true });
  };
  const p = snap.prices;
  const set = (patch: Partial<Settings>, what: string) => api.setSettings(patch).catch(() => toast(`Couldn't save ${what} on this computer.`));
  const models = [...new Set(snap.records.map((r) => r.model))].sort();
  const health = new Map(sourceHealth(snap.history, snap.tools, snap.limits).map((h) => [h.tool, h]));
  const tool = (id: ToolId) => {
    const t = snap.tools[id];
    const last = hasLimits(id) ? snap.limits[id]?.lastAttempt?.state.kind : undefined;
    const h = health.get(id)!;
    const tag = h.changed ? <span className="badge bad">{h.changed.kind === "unreadable" ? "Can't read" : "Format changed"}</span> : !t ? <span className="badge">Looking…</span> : !t.found ? <span className="badge bad">Not found</span> : last === "signed-out" ? <span className="badge">Signed out</span> : <span className="badge live">Found</span>;
    return (
      <div className="srow" key={id}>
        <div>
          <div className="t"><Glyph tool={id} /> {TOOL_NAMES[id]} {tag}</div>
          <div className="d">
            {t?.found ? <><code>{t.path}</code>{t.version ? ` · version ${t.version}` : ""}</> : t ? <>Not on this computer. <a href={TOOLS[id].install} target="_blank" rel="noreferrer">Get {TOOL_NAMES[id]}</a></> : "Checking this computer."}
            {!t?.found && hasLimits(id) && (h.history?.lines ?? 0) > 0 && <><br />Its history is read from its files; its limits need its command.</>}
            <FormatState h={h} toast={toast} />
          </div>
        </div>
        <span />
      </div>
    );
  };
  const hidden = s.hiddenLimits ?? [];
  const groups = limitGroups(snap);
  const signIns = snap.toolAccounts.filter((a) => snap.toolAccounts.some((b) => b.tool === a.tool && b !== a));
  const same = sameAccount(snap);
  const signInState = (a: ToolAccount) => {
    const st = snap.limits[a.source], last = st?.lastAttempt?.state.kind;
    if (same.has(a.source)) return `Same account as ${same.get(a.source)}: shown once`;
    if (!st) return "Turned off under Limits";
    if (st.checking) return "Checking…";
    return !last ? "Not checked yet" : last === "signed-out" ? "Signed out" : last === "rows" ? "Read" : last === "error" ? "Couldn't read" : "No limit reading";
  };
  const accountFolders = signIns.length > 0 && <>
    <h2>Several sign-ins</h2>
    <div className="card">
      <div className="srow"><div className="d">Each folder below holds a sign-in of its own and is asked for its own limits. A folder counts when it is ticked under Data.</div><span /></div>
      {signIns.map((a) => (
        <div key={a.source} className="srow">
          <div><div className="t"><Glyph tool={a.tool} /> {TOOL_NAMES[a.tool]} · {a.name}{a.fromEnv && <span className="faint"> · from {TOOLS[a.tool].homeVar}</span>}</div><div className="d">{a.dir}</div></div>
          <span className="faint">{signInState(a)}</span>
        </div>
      ))}
    </div>
  </>;

  const body: Record<SectionId, ReactNode> = {
    limits: <>
      <h2>Limits</h2>
      <div className="card">
        <div className="srow">
          <div><div className="t">Check limits every <span className="badge stale" title="Neither vendor publishes a limit for these reads">Provisional presets</span></div><div className="d">While you use this window, or while one of a tool's limits is at 80% or more. Otherwise a tool you use here is asked every 15 minutes, and one you don't, every hour. No prompt, no model call.</div></div>
          <div className="seg" role="group" aria-label="Interval">
            {INTERVAL_PRESETS.map((m) => <button key={m} aria-pressed={s.limitIntervalMin === m} onClick={() => api.setSettings({ limitIntervalMin: m }).then(() => toast(`Limits will be checked every ${m} minutes while you use Toolstat.`), () => toast("Couldn't save the interval on this computer."))}>{m} min</button>)}
          </div>
        </div>
        <div className="srow col">
          <div><div className="t">Rows on the Limits page</div><div className="d">Turn off what you don't need, there and in Limits widgets. An account turned off as a whole is not asked.</div></div>
          {groups.length ? <div><LimitRows groups={groups} hidden={hidden} save={(h) => set({ hiddenLimits: h }, "the Limits rows")} /></div> : <div className="d">Each tool's rows appear here after its first reading.</div>}
        </div>
        <div className="srow col">
          <details className="more"><summary>How limits are read</summary>
            <div className="d">One check per tool at a time. Refresh shares the same limit and waits at least a minute between checks. While the screen is locked, on Windows and Mac, no tool is asked; hub accounts are always read at the chosen interval. A tool that is signed out, missing or reports no limits is asked hourly: use its check button after signing in.</div>
            <div className="d">Latest readings only: date ranges and dashboard selections don't apply. Claude Code, Codex, Grok and Kimi Code are asked for their windows directly, with no chat message and no model call; Muse is asked the same way, and may have no reading before your first use in a new window. A reading shows when Toolstat read it, not how fresh the tool's own data is. A window a tool doesn't report is not drawn, never guessed. A session window with no reset time and nothing used has not started yet: it starts with your next message.</div>
            <div className="d">Your own CLIProxyAPI hub can also supply limits for each Claude Code, Codex, Kimi, Grok and Antigravity account it lists, read from that account's usage page; Meta accounts are read from Muse itself.</div>
          </details>
        </div>
      </div>
    </>,

    accounts: <>
      {accountFolders}
      <details className="more" open={!!snap.hub.url || undefined}><summary>I use a CLIProxyAPI hub</summary><div className="card"><HubSettings snap={snap} toast={toast} /></div></details>
    </>,

    look: <>
      <h2>Appearance</h2>
      <div className="card">
        <div className="srow">
          <div><div className="t">Theme</div><div className="d">{s.theme === "system" ? `Following your system, now ${sysDark ? "Dark" : "Light"}.` : `${s.theme === "dark" ? "Dark" : "Light"} until you choose System again.`}</div></div>
          <div className="seg" role="group" aria-label="Theme">
            {(["system", "light", "dark"] as ThemePref[]).map((v) => <button key={v} aria-pressed={s.theme === v} onClick={() => set({ theme: v }, "the theme")}>{v[0].toUpperCase() + v.slice(1)}</button>)}
          </div>
        </div>
        <div className="srow">
          <div><div className="t">Background</div><div className="d">Solid, a soft gradient, or a still aurora of three colours.</div></div>
          <div className="seg" role="group" aria-label="Background">
            {(["solid", "gradient", "aurora"] as Background[]).map((v) => <button key={v} aria-pressed={s.background === v} onClick={() => set({ background: v }, "the background")}>{v[0].toUpperCase() + v.slice(1)}</button>)}
          </div>
        </div>
        <div className="srow">
          <div><div className="t">Spacing</div><div className="d">Compact fits more on one screen.</div></div>
          <div className="seg" role="group" aria-label="Spacing">
            {(["comfortable", "compact"] as const).map((v) => <button key={v} aria-pressed={s.density === v} onClick={() => set({ density: v }, "the spacing")}>{v[0].toUpperCase() + v.slice(1)}</button>)}
          </div>
        </div>
        <div className="srow">
          <div><div className="t">Motion</div><div className="d">Reduced replaces movement with plain fades. System follows your computer's setting.</div></div>
          <div className="seg" role="group" aria-label="Motion">
            {(["system", "full", "reduced"] as const).map((v) => <button key={v} aria-pressed={s.motion === v} onClick={() => set({ motion: v }, "motion")}>{v[0].toUpperCase() + v.slice(1)}</button>)}
          </div>
        </div>
        <div className="srow">
          <div><div className="t">Project icons</div><div className="d">Each project's own favicon or app icon, else a two-letter tile. Only those image files are opened.</div></div>
          <label className="switch"><input type="checkbox" checked={s.projectIcons} onChange={() => set({ projectIcons: !s.projectIcons }, "project icons")} aria-label="Project icons" /><span /></label>
        </div>
        <div className="srow col">
          <div><div className="t">Provider colours</div><div className="d">Each provider keeps one colour family; its models get shades of it. Changing a provider recolours its models too.</div></div>
          <div className="swatches">
            {TOOL_IDS.map((f) => (
              <label key={f} className="swatch"><input type="color" value={familyColor(f, s.colors)} onChange={(e) => set({ colors: { ...s.colors, [`family:${f}`]: e.target.value } }, "the colour")} /><span>{FAMILY_NAME[f]}</span></label>
            ))}
            {Object.keys(s.colors).length > 0 && <button className="btn ghost" onClick={() => set({ colors: {} }, "the colours")}>Reset all colours</button>}
          </div>
          {models.length > 0 && <details className="more"><summary>Model colours ({models.length})</summary>
            <div className="swatches">
              {models.map((m) => <label key={m} className="swatch"><input type="color" value={/^#[0-9a-f]{6}$/i.test(color("model", m)) ? color("model", m) : "#888888"} onChange={(e) => set({ colors: { ...s.colors, [`model:${m}`]: e.target.value } }, "the colour")} /><span>{name("model", m)}</span></label>)}
            </div>
          </details>}
        </div>
      </div>
    </>,

    data: <>
      <h2>Folders</h2>
      <div className="card"><div className="srow col">
        <div><div className="t">Folders Toolstat may read</div><div className="d">Only ticked folders are read. Unticking one removes its usage from the dashboards; the files themselves are never changed.</div></div>
        <FolderList folders={folders} setFolders={setFolders} candidates={snap.folderCandidates} counts={foldersEdited ? undefined : snap.history.perFolder} scanning={snap.history.scanning} />
        <div className="dact" style={{ marginTop: 4 }}>
          <span className="faint">{snap.history.scanning ? `Reading ${snap.history.filesDone.toLocaleString()} of ${snap.history.filesTotal.toLocaleString()} files…` : foldersEdited ? "Save to read the changed folders." : ""}</span>
          <button className="btn ghost" disabled={rescanning || snap.history.scanning || foldersEdited} title={foldersEdited ? "Save first: a read covers the saved folders" : undefined} onClick={async () => {
            setRescanning(true);
            const r = await rescan().finally(() => setRescanning(false));
            toast(`Folders read again. ${rescanMessage(r.change, r.errors, r.saveError)}`);
          }}>Read folders again</button>
          <button className="btn ghost" disabled={!foldersEdited} onClick={() => setFolders(offered.folders)}>Undo changes</button>
          <button className="btn primary" disabled={!foldersEdited} onClick={() => api.setSettings({ folders, seenFolders: offered.seen }).then(() => toast("Folders saved. Reading them now."), () => toast("Couldn't save the folders on this computer."))}>Save folders</button>
        </div>
      </div></div>

      <h2>Tools on this computer</h2>
      <div className="card">
        {TOOL_IDS.map(tool)}
        <div className="srow">
          <div><div className="t">History</div><div className="d">
            {snap.history.scanning ? `Reading ${snap.history.filesDone} of ${snap.history.filesTotal} files…` : snap.history.lastScanAt ? `${snap.records.length.toLocaleString()} model responses from ${snap.history.filesTotal} files. Checked for new usage every minute.` : "Not read yet."}
            {snap.history.skippedLines > 0 && ` ${snap.history.skippedLines} unreadable lines skipped.`}
            {snap.history.errors.length > 0 && ` Some files could not be read: ${snap.history.errors[0]}`}
          </div></div>
          <button className="btn" disabled={rescanning} onClick={async () => {
            setRescanning(true);
            const r = await rescan().finally(() => setRescanning(false));
            toast(`Tools checked again. ${rescanMessage(r.change, r.errors, r.saveError)}`);
          }}>{rescanning ? "Checking…" : "Check again"}</button>
        </div>
      </div>

      <h2>Prices</h2>
      <div className="card"><div className="srow">
        <div><div className="t">Public prices from LiteLLM</div><div className="d">
          {p.source === "bundled" ? `Using the copy bundled with Toolstat, dated ${fmtDate(p.fetchedAt)}.` : `Updated ${fmtDate(p.fetchedAt)}${p.source === "saved" ? " (saved copy)" : ""}. Checked daily.`}
          {p.lastError && ` Latest update failed: ${p.lastError}.`} Models without a public price stay unpriced, never $0.
        </div></div><span />
      </div></div>
    </>,

    window: <>
      <h2>Version</h2>
      <div className="card"><div className="srow">
        <div><div className="t">Toolstat {snap.appVersion}</div><div className="d">{updateLine(snap.update)}</div></div>
        {snap.update.phase === "ready" ? <button className="btn primary" onClick={() => void api.installUpdate()}>Update</button>
          : <button className="btn" disabled={snap.update.phase !== "idle"} onClick={() => void api.checkUpdate()}>Check for updates</button>}
      </div></div>

      <h2>Window and keys</h2>
      <div className="card">
        <div className="srow">
          <div><div className="t">Start when you sign in</div><div className="d">Opens Toolstat when you sign in to this computer, on the page you left.</div></div>
          <label className="switch"><input type="checkbox" checked={s.startAtLogin} onChange={() => set({ startAtLogin: !s.startAtLogin }, "the start setting")} aria-label="Start when you sign in" /><span /></label>
        </div>
        <div className="srow col">
          <div><div className="t">Keyboard</div><div className="d">The window remembers its size, place and full screen.</div></div>
          <dl className="keys">
            <dt><kbd>1</kbd> to <kbd>9</kbd></dt><dd>Limits, then your dashboards in order (not while typing in a field)</dd>
            <dt><kbd>{KEY.alt}</kbd> + <kbd>1</kbd> to <kbd>9</kbd></dt><dd>The same, anywhere</dd>
            <dt><kbd>Ctrl</kbd> + <kbd>Tab</kbd></dt><dd>Next page; with <kbd>Shift</kbd>, the previous one</dd>
            <dt><kbd>F</kbd></dt><dd>Focus mode: every button and menu hides; point at the bottom edge to bring the bar back</dd>
            <dt><kbd>{KEY.full}</kbd></dt><dd>Full screen: dashboards stretch to fit the screen, landscape or portrait</dd>
            <dt><kbd>Esc</kbd></dt><dd>Leave a text field, close a menu, then leave focus mode</dd>
            <dt><kbd>{KEY.mod}</kbd> + <kbd>,</kbd></dt><dd>Settings</dd>
          </dl>
        </div>
      </div>
    </>,

    privacy: <>
      <h2>Diagnostics</h2>
      <div className="card">
        <div className="srow">
          <div><div className="t">Logs and crash reports</div><div className="d">Kept on this computer so problems can be traced. Nothing is uploaded; logs hold no usage records and no keys.</div></div>
          <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
            <button className="btn" onClick={() => void api.openLogs()}>Open logs folder</button>
            <button className="btn" onClick={() => void api.copyDiagnostics().then(() => toast("Diagnostics copied. Paste them where you report the problem."), () => toast("Couldn't read the diagnostics."))}>Copy diagnostics</button>
          </span>
        </div>
      </div>

      <h2>Privacy</h2>
      <div className="card"><div className="srow col">
        <div><div className="t">What Toolstat reads and writes</div><div className="d">Only the folders ticked under Data. No AI calls, and your usage goes nowhere.</div></div>
        <details className="more"><summary>The details</summary><div className="d">
          Toolstat reads only the folders ticked under Data, where a tool you install later is added by itself, and asks the installed tools for their limits; the tools use their own sign-in and contact their own services to answer. To name and mark a project it also looks in the project's own folder for its icon and Git name, and it reads Grok's settings file. Toolstat itself never opens credential files, never edits the tools' settings, makes no AI calls and sends your usage nowhere. It downloads public prices from GitHub (LiteLLM), and at start and once a day asks GitHub whether a newer Toolstat is out; it installs one only when you press Update and only if Toolstat's own release key signed it. If you connect your own CLIProxyAPI hub, Toolstat holds the hub's management key, encrypted, and asks the hub only for its account list and each account's usage page: never a model call, and never an account's sign-in. Toolstat writes a running log (timings, checks, errors) and keeps crash dumps on this computer. Its own files are in your user data folder (<code>%APPDATA%\Toolstat</code> on Windows, <code>~/Library/Application Support/Toolstat</code> on Mac, <code>~/.config/Toolstat</code> on Linux).
        </div></details>
      </div></div>
      <p className="faint" style={{ fontSize: 12.5, marginTop: 20 }}>Toolstat {snap.appVersion} · free software under the AGPL-3.0-only licence, <a href="https://github.com/MoAndTheMonkeys/toolstat" target="_blank" rel="noreferrer">source code</a> · not made by the companies whose tools it reads</p>
    </>,
  };

  return (
    <div className="set setpage">
      <nav className="setnav" aria-label="Settings sections">
        <ul>{SECTIONS.map((x) => <li key={x.id}><button className="tab" aria-current={at === x.id ? "page" : undefined} aria-controls={`set-${x.id}`} onClick={() => choose(x.id)}>{x.name}</button></li>)}</ul>
      </nav>
      {SECTIONS.map((x) => <section key={x.id} id={`set-${x.id}`} aria-label={x.name} tabIndex={-1} hidden={at !== x.id}>{body[x.id]}</section>)}
    </div>
  );
}
