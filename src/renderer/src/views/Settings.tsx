import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { FAMILY_NAME, familyColor } from "@shared/colors";
import { DB_TOOLS, formatChangedText, INTERVAL_PRESETS, sourceHealth, TOOL_IDS, TOOL_NAMES, type AppSnapshot, type FormatChange, type SourceHealth, type Background, type DataFolder, type ToolAccount, type RescanResult, type Settings, type ThemePref, type ToolId, type UpdateState, withKnownFolders } from "@shared/types";
import { hasLimits, TOOLS } from "@shared/tool-table";
import { rescanMessage } from "@shared/refresh";
import { hideWindows, limitHidden, limitSwitches, readState, sameAccount } from "@shared/limit-rows";
import { fmtCount, fmtDate } from "@shared/query";
import { api } from "../app-state";
import { Glyph, KEY } from "../ui";
import { HubSettings } from "../accounts";
import { editedFolders, type FolderEdit, FolderList } from "../Folders";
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

/** One switch per account, its windows as checkboxes under it, and the last answer of one that has no windows. */
function LimitRows({ groups, hidden, save }: { groups: ReturnType<typeof limitSwitches>; hidden: string[]; save: (hidden: string[]) => void }) {
  return groups.map((g) => {
    const solo = g.lines.length === 1, label = TOOL_NAMES[g.tool];
    return (
      <div className="lsgroup" key={g.tool}>
        {!solo && <div className="lstool"><Glyph tool={g.tool} />{label}</div>}
        {g.lines.map((l) => {
          const name = l.name ?? (solo ? null : "This computer");
          const rowLabel = (w: string) => `Show ${label} ${[l.name, w].filter(Boolean).join(" · ")}`;
          const ids = l.windows.map((w) => w.id);
          const shown = ids.filter((i) => !limitHidden(hidden, l.source, i)).length;
          const on = ids.length ? shown > 0 : !hidden.includes(`${l.source}/*`), mixed = on && shown < ids.length;
          const set = (change: string[], off: boolean) => save(ids.length || off ? hideWindows(hidden, l.source, ids, change, off) : hidden.filter((k) => k !== `${l.source}/*`));
          return (
            <div className={`lsline${solo ? " solo" : ""}`} key={l.source}>
              <div className="lsname">{solo ? <><Glyph tool={g.tool} />{label}{name && <span className="faint">{name}</span>}</> : name}{l.status && <span className="faint">{on ? l.status : "Turned off"}</span>}</div>
              <label className={`switch${mixed ? " mixed" : ""}`}><input type="checkbox" checked={on} ref={(el) => { if (el) el.indeterminate = mixed; }} onChange={() => set(ids, on)} aria-label={l.windows.length === 1 ? rowLabel(l.windows[0].label) : `Show ${label} ${name ?? ""}`.trim()} /><span /></label>
              {l.windows.length > 1 && (
                <div className="lswins">
                  {l.windows.map((w) => {
                    const shows = !limitHidden(hidden, l.source, w.id);
                    return <label key={w.id} className="wchip"><input type="checkbox" checked={shows} onChange={() => set([w.id], shows)} aria-label={rowLabel(w.label)} />{w.label}</label>;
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
  if (c.kind === "skipped") return `${fmtCount(c.skipped)} of its newest ${fmtCount(c.lines)} lines couldn't be read.`;
  if (c.kind === "schema") return `Its database has no ${c.missing}.`;
  if (c.kind === "unreadable") return "Its database couldn't be opened or read. Toolstat tries again at every read.";
  return c.fields.length ? `Its limits reply had these fields: ${c.fields.join(", ")}.` : "Its limits reply had a shape Toolstat doesn't know.";
}

/** A tool's history and format state, with what stopped reading. */
function FormatState({ h, toast }: { h: SourceHealth; toast: (m: string) => void }) {
  const rows = DB_TOOLS.has(h.tool) ? "rows" : "lines";
  const read = h.history && <><br />{`Newest ${fmtCount(h.history.lines)} ${rows} read`}{h.history.skipped > 0 ? `, ${fmtCount(h.history.skipped)} skipped` : ""}.</>;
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
  const [edit, setEdit] = useState<FolderEdit | null>(null);
  const folders = editedFolders(edit, offered.folders);
  const setFolders = (next: DataFolder[]) => setEdit({ on: offered.folders, folders: next });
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
  const groups = limitSwitches(snap);
  const several = (a: ToolAccount) => snap.toolAccounts.some((b) => b.tool === a.tool && b !== a);
  const signIns = snap.toolAccounts.filter((a) => several(a) || snap.tools[a.tool]?.found);
  const same = sameAccount(snap);
  const signInState = (a: ToolAccount) => {
    return same.has(a.source) ? `Same account as ${same.get(a.source)}: shown once` : readState(snap.limits[a.source]);
  };
  const accountFolders = <>
    <h2>Sign-ins on this computer</h2>
    <div className="card">
      <div className="srow"><div className="d">{signIns.length ? "Toolstat asks each of these for its limits. A second sign-in of a tool is listed when its folder is ticked under Data. To sign in or out, use the tool itself." : "No tool with plan limits was found on this computer."}</div><span /></div>
      {signIns.map((a) => (
        <div key={a.source} className="srow">
          <div><div className="t"><Glyph tool={a.tool} /> {TOOL_NAMES[a.tool]}{several(a) && ` · ${a.name}`}{a.fromEnv && <span className="faint"> · from {TOOLS[a.tool].homeVar}</span>}</div><div className="d">{a.dir}</div></div>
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
          <div><div className="t">Check limits every</div><div className="d">While you use this window, or when a limit is nearly used up. In the background Toolstat asks less often: every 15 minutes for a tool in use, every hour for the others.</div></div>
          <div className="seg" role="group" aria-label="Interval">
            {INTERVAL_PRESETS.map((m) => <button key={m} aria-pressed={s.limitIntervalMin === m} onClick={() => api.setSettings({ limitIntervalMin: m }).then(() => toast(`Limits will be checked every ${m} minutes while you use Toolstat.`), () => toast("Couldn't save the interval on this computer."))}>{m} min</button>)}
          </div>
        </div>
        <div className="srow col">
          <div><div className="t">Rows on the Limits page</div><div className="d">Turn off what you don't want to see on the Limits page and in Limits widgets. Toolstat stops asking an account that is turned off.</div></div>
          {groups.length ? <div><LimitRows groups={groups} hidden={hidden} save={(h) => set({ hiddenLimits: h }, "the Limits rows")} /></div> : <div className="d">No tool with plan limits was found on this computer.</div>}
        </div>
        <div className="srow col">
          <details className="more"><summary>How limits are read</summary>
            <ul className="d">
              <li>Toolstat asks each tool for the limits it shows you itself. No message is sent and no model is called.</li>
              <li>A tool is asked at most once a minute. One that is signed out or reports no limits is asked every hour: after you sign in, press Retry on the Limits page.</li>
              <li>While the screen is locked, on Windows and Mac, only the accounts of a connected hub are asked.</li>
              <li>These are the latest readings, so a dashboard's dates and selection don't change them. A reading says when Toolstat took it; the tool's own figure can be older.</li>
              <li>A limit that a tool doesn't report is left out, never guessed. Muse may report none until you first use it in a new window, and a 5-hour session marked "not started" begins with your next message.</li>
            </ul>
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
          <span className="faint">{snap.history.scanning ? `Reading ${fmtCount(snap.history.filesDone)} of ${fmtCount(snap.history.filesTotal)} files…` : foldersEdited ? "Save to read the changed folders." : ""}</span>
          <button className="btn ghost" disabled={rescanning || snap.history.scanning || foldersEdited} title={foldersEdited ? "Save first: a read covers the saved folders" : undefined} onClick={async () => {
            setRescanning(true);
            const r = await rescan().finally(() => setRescanning(false));
            toast(`Folders read again. ${rescanMessage(r.change, r.errors, r.saveError)}`);
          }}>Read folders again</button>
          <button className="btn ghost" disabled={!foldersEdited} onClick={() => setEdit(null)}>Undo changes</button>
          <button className="btn primary" disabled={!foldersEdited} onClick={() => api.setSettings({ folders, seenFolders: offered.seen }).then(() => { setEdit(null); toast("Folders saved. Reading them now."); }, () => toast("Couldn't save the folders on this computer."))}>Save folders</button>
        </div>
      </div></div>

      <h2>Tools on this computer</h2>
      <div className="card">
        {TOOL_IDS.map(tool)}
        <div className="srow">
          <div><div className="t">History</div><div className="d">
            {snap.history.scanning ? `Reading ${fmtCount(snap.history.filesDone)} of ${fmtCount(snap.history.filesTotal)} files…` : snap.history.lastScanAt ? `${fmtCount(snap.records.length)} model responses from ${fmtCount(snap.history.filesTotal)} files. Checked for new usage every minute.` : "Not read yet."}
            {snap.history.skippedLines > 0 && ` ${fmtCount(snap.history.skippedLines)} unreadable lines skipped.`}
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
        <div><div className="t">Toolstat {snap.appVersion}</div><div className="d">{updateLine(snap.update)}</div><p className="maker">Made by MO and The Monkeys</p></div>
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
        <details className="more"><summary>The details</summary><ul className="d">
          <li>It reads the history folders ticked under Data; a tool you install later is ticked there by itself. In a project's own folder it looks only for its icon and Git name. It also reads Grok's settings file.</li>
          <li>It asks the installed tools for their limits. They answer with their own sign-in, from their own services. Toolstat never opens a sign-in file, never changes a tool's settings and calls no model.</li>
          <li>It downloads public prices from GitHub (LiteLLM). At start and once a day it asks GitHub whether a newer Toolstat is out, and installs one only when you press Update and Toolstat's release key signed it.</li>
          <li>If you connect a CLIProxyAPI hub, it keeps the hub's management key encrypted on this computer and asks the hub for its account list and each account's usage page, nothing else.</li>
          <li>It keeps its settings, a copy of the figures it read, and a log of timings, checks and errors on this computer. Open logs folder, above, shows where.</li>
        </ul></details>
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
