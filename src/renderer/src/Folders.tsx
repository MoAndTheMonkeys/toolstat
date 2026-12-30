// The folders Toolstat may read, chosen on the first screen and changed later in Settings. Nothing is read and no tool
// is started before Start.
import { useEffect, useRef, useState } from "react";
import { fmtCount, fmtDayShort } from "@shared/query";
import { hasLimits, TOOLS } from "@shared/tool-table";
import { TOOL_IDS, TOOL_NAMES, type AppSnapshot, type DataFolder, type DiscoverReply, folderKey, type FoundFolder, type FolderCandidate, type FolderKind, type Settings, type ToolId, withKnownFolders } from "@shared/types";
import { api } from "./app-state";
import { Glyph, Icon, TOOL_COLOR } from "./ui";

/** Windows paths ignore case; elsewhere two spellings are two folders. */
const fold = navigator.userAgent.includes("Windows") ? (p: string) => p.toLowerCase() : (p: string) => p;

/**
 * What the last read found in a ticked folder: "reading…" while a read runs, the response count, or that it found none.
 * Null when there is no saved read to report, such as for a folder not saved yet.
 */
export function folderResult(f: DataFolder, counts: Record<string, number> | undefined, scanning: boolean): string | null {
  if (!f.enabled || !counts) return null;
  if (scanning) return "reading…";
  const n = counts[folderKey(f)];
  return n == null ? null : n === 0 ? "no responses found" : `${fmtCount(n)} response${n === 1 ? "" : "s"}`;
}

/** Unsaved changes to the folders, with the list `on` which they were made. */
export interface FolderEdit { on: DataFolder[]; folders: DataFolder[] }

/** The folders to show and save: a folder Toolstat added since the change was made joins it, so saving can't drop it. */
export const editedFolders = (edit: FolderEdit | null, now: DataFolder[]): DataFolder[] =>
  edit ? [...edit.folders, ...now.filter((f) => ![...edit.on, ...edit.folders].some((x) => folderKey(x) === folderKey(f)))] : now;

/** Search a folder or drive for history, and add what is found to the folders. */
function FolderSearch({ folders, setFolders, label }: { folders: DataFolder[]; setFolders: (f: DataFolder[]) => void; label: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ folders: number; found: number } | null>(null);
  const [result, setResult] = useState<DiscoverReply | null>(null);
  // Progress belongs to the search this list started; leaving the page stops that search.
  const mine = useRef(false);
  useEffect(() => {
    const off = api.onDiscoverProgress((p) => { if (mine.current) setBusy(p); });
    return () => { off(); if (mine.current) api.cancelDiscover(); };
  }, []);
  const same = (f: FoundFolder) => (x: DataFolder) => x.kind === f.kind && fold(x.path) === fold(f.path);
  const ticked = (f: FoundFolder) => folders.some((x) => same(f)(x) && x.enabled);
  const search = async () => {
    setMsg(null);
    setResult(null);
    setShowDeep(false);
    mine.current = true;
    try { setResult(await api.pickFolder()); } catch { setMsg("Couldn't search that folder."); } finally { mine.current = false; setBusy(null); }
  };
  const addFound = (found: FoundFolder[]) => {
    const fresh = found.filter((f) => !folders.some(same(f)));
    setFolders([...folders.map((x) => (found.some((f) => same(f)(x)) ? { ...x, enabled: true } : x)), ...fresh.map((f) => ({ path: f.path, kind: f.kind!, enabled: true }))]);
  };
  const [showDeep, setShowDeep] = useState(false);
  // A tool keeps its history a few folders below a home folder; deeper finds are mostly copies and backups.
  const depth = (p: string) => (result ? p.slice(result.root.length).split(/[\\/]/).filter(Boolean).length : 0);
  const near = result?.found.filter((f) => depth(f.path) <= 4) ?? [], deep = result?.found.filter((f) => depth(f.path) > 4) ?? [];
  const addable = [...near, ...(showDeep ? deep : [])].filter((f) => f.kind && !ticked(f));
  return (
    <>
      <div className="fadd">
        <button className="btn" disabled={!!busy} onClick={() => void search()}>{label}</button>
        {busy ? <><span className="faint">Searching… {fmtCount(busy.folders)} folders looked at, {busy.found} with history</span><button className="btn ghost" onClick={() => api.cancelDiscover()}>Stop</button></> : msg && <span className="faint">{msg}</span>}
      </div>
      {result && (
        <div className="fscan" role="region" aria-label="Search results">
          <div className="fscanhead">
            <b>{result.found.length ? `Found ${near.length || result.found.length} history folder${(near.length || result.found.length) === 1 ? "" : "s"} in ${result.root}` : `No history found in ${result.root}`}</b>
            {!result.complete && <span className="faint">Stopped after {fmtCount(result.folders)} folders. Search a smaller folder to look at the rest.</span>}
            <button className="ib" aria-label="Close the search results" onClick={() => setResult(null)}>×</button>
          </div>
          {[...near, ...(showDeep ? deep : [])].map((f) => (
            <div key={`${f.kind}|${f.path}`} className="folder">
              <span className="fcheck">
                <span className="dot" style={{ background: f.kind ? TOOL_COLOR[f.kind] : "var(--line-2)" }} />
                <span>
                  <b>{f.kind ? `${TOOL_NAMES[f.kind]} · ${TOOLS[f.kind].company}` : "Not recognised"}</b>
                  <code>{f.path}</code>
                  <small className="faint">{fmtCount(f.files)} file{f.files === 1 ? "" : "s"} · newest {fmtDayShort(f.newest)}, {new Date(f.newest).getFullYear()}{f.kind ? "" : " · token records from a tool Toolstat can't read yet"}</small>
                </span>
              </span>
              <span />
              {!f.kind ? <span /> : ticked(f) ? <span className="faint">Ticked</span> : <button className="btn" onClick={() => addFound([f])}>Add</button>}
            </div>
          ))}
          {deep.length > 0 && !showDeep && <div className="fadd"><button className="btn ghost" onClick={() => setShowDeep(true)}>Show {deep.length} more, deeper inside other folders (often copies or backups)</button></div>}
          {addable.length > 1 && <div className="fadd"><button className="btn primary" onClick={() => addFound(addable)}>Add all {addable.length}</button></div>}
        </div>
      )}
    </>
  );
}

export function FolderList({ folders, setFolders, candidates, counts, scanning = false }: { folders: DataFolder[]; setFolders: (f: DataFolder[]) => void; candidates: FolderCandidate[]; counts?: Record<string, number>; scanning?: boolean }) {
  // A tool counts as missing only when none of its usual folders exists (spare locations are normal).
  const missing = [...new Set(candidates.filter((c) => !candidates.some((x) => x.kind === c.kind && x.exists) && !folders.some((f) => f.kind === c.kind)).map((c) => c.kind))];
  const known = new Set(candidates.map((c) => c.path));
  return (
    <div className="folders">
      {folders.map((f, i) => (
        <div key={f.kind + f.path} className={`folder ${f.enabled ? "on" : ""}`}>
          <label className="fcheck">
            <input type="checkbox" checked={f.enabled} onChange={() => setFolders(folders.map((x, j) => (j === i ? { ...x, enabled: !x.enabled } : x)))} />
            <span>
              <b>{TOOL_NAMES[f.kind]} history</b>
              <code>{f.path}</code>
              {folderResult(f, counts, scanning) && <small className="fresult">{folderResult(f, counts, scanning)}</small>}
            </span>
          </label>
          {known.has(f.path) ? <span /> : <select className="s" value={f.kind} aria-label="What this folder holds" onChange={(e) => setFolders(folders.map((x, j) => (j === i ? { ...x, kind: e.target.value as FolderKind } : x)))}>
            {TOOL_IDS.map((k) => <option key={k} value={k}>{TOOL_NAMES[k]} history</option>)}
          </select>}
          <button className="ib" title="Remove from the list" aria-label={`Remove ${f.path}`} onClick={() => setFolders(folders.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      {missing.length > 0 && (
        <div className="faint fmissing">Not found on this computer: {missing.map((k) => TOOL_NAMES[k]).join(", ")}. Search a folder or drive if it lives somewhere else.</div>
      )}
      <FolderSearch folders={folders} setFolders={setFolders} label="Search a folder or drive…" />
    </div>
  );
}

const names = (ids: ToolId[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(ids.map((t) => TOOL_NAMES[t]));

/** What Start saves. A tool left out counts as offered, so a history folder it gets later arrives unticked. */
export const firstChoice = (folders: DataFolder[], seen: string[], off: ReadonlySet<ToolId>) =>
  ({ folders, seenFolders: [...seen, ...[...off].map((t) => `${t}|`)], hiddenLimits: [...off].filter(hasLimits).map((t) => `${t}/*`) });

/** The first screen: what was found by name on this computer, what Start reads and asks, and Start. */
export function Onboarding({ snap, done }: { snap: AppSnapshot; done: (patch: Partial<Settings>) => Promise<void> }) {
  const offered = withKnownFolders([], snap.folderCandidates, []);
  const [added, setAdded] = useState<DataFolder[]>([]);
  const [off, setOff] = useState<ReadonlySet<ToolId>>(new Set());
  const [icons, setIcons] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [looked, setLooked] = useState<"looking" | "nothing" | null>(null);
  const folders = [...offered.folders, ...added].map((f) => ({ ...f, enabled: !off.has(f.kind) }));
  const found = TOOL_IDS.filter((t) => snap.tools[t]?.found || folders.some((f) => f.kind === t));
  const on = found.filter((t) => !off.has(t));
  const read = on.filter((t) => folders.some((f) => f.kind === t)), asked = on.filter((t) => hasLimits(t) && snap.tools[t]?.found);
  const start = async () => {
    setBusy(true); setErr(null);
    try { await done({ ...firstChoice(folders, offered.seen, off), projectIcons: icons, lastPage: "limits" }); }
    catch { setErr("Couldn't save your choice on this computer. Try again."); setBusy(false); }
  };
  const lookAgain = () => { setLooked("looking"); void api.rescan().then(() => setLooked("nothing"), () => { setLooked(null); setErr("Couldn't look for tools. Try again."); }); };
  const add = (f: DataFolder[]) => {
    setAdded(f.filter((x) => !offered.folders.some((o) => folderKey(o) === folderKey(x))));
    setOff(new Set([...off].filter((t) => !f.some((x) => x.kind === t && x.enabled))));
  };
  const search = <FolderSearch folders={folders} setFolders={add} label="Look in another folder" />;
  return (
    <main className="onboard">
      <div className="obhero">
        <div className="obbrand">{Icon.brand}<h1>Toolstat</h1></div>
        <h2>{found.length ? "Your coding tools, at a glance." : "No coding tool found yet."}</h2>
        {found.length ? <>
          <ul className="chips obfound" aria-label="Found on this computer">{found.map((t) => <li key={t} className={off.has(t) ? "off" : ""}><Glyph tool={t} />{TOOL_NAMES[t]}</li>)}</ul>
          <p>{on.length === 0 ? "Everything is unticked, so Start reads nothing." : <>Start {[read.length && `reads the token counts in the history of ${names(read)}`, asked.length && `asks ${names(asked)} for your limits with the sign-in you already have`].filter(Boolean).join(", and ")}.</>} No message is sent, no model is called and nothing is uploaded.</p>
        </> : <p>Toolstat shows the use and the limits of the coding tools on this computer. Install one and check again, or look for its history in another folder.</p>}
      </div>
      {!found.length && <div className="chips">{TOOL_IDS.map((t) => <a key={t} className="btn" href={TOOLS[t].install} target="_blank" rel="noreferrer"><Glyph tool={t} />Get {TOOL_NAMES[t]}</a>)}</div>}
      {found.length ? <details className="more obchoose">
        <summary>Choose what to read</summary>
        <div className="folders">
          {found.map((t) => (
            <label key={t} className={`folder fcheck ${off.has(t) ? "" : "on"}`}>
              <input type="checkbox" checked={!off.has(t)} onChange={() => setOff(new Set(off.has(t) ? [...off].filter((x) => x !== t) : [...off, t]))} />
              <span><b>{TOOL_NAMES[t]}</b>{folders.filter((f) => f.kind === t).map((f) => <code key={f.path}>{f.path}</code>)}{!folders.some((f) => f.kind === t) && <small className="faint">No history on this computer yet.</small>}</span>
            </label>
          ))}
          <label className="folder fcheck"><input type="checkbox" checked={icons} onChange={() => setIcons(!icons)} /><span><b>Project icons</b><small className="faint">Opens each project's own favicon or app icon, and no other project file.</small></span></label>
          {search}
        </div>
      </details> : <div className="folders">{search}</div>}
      <div className="obact">
        {err && <span className="bad" role="alert">{err}</span>}
        {!found.length && looked === "nothing" && <span className="faint" role="status">Still none found on this computer.</span>}
        {!found.length && <button className="btn" disabled={looked === "looking"} onClick={lookAgain}>{looked === "looking" ? "Checking…" : "Check again"}</button>}
        <button className={`btn big ${found.length ? "primary" : "ghost"}`} disabled={busy} onClick={() => void start()}>{found.length ? "Start" : "Open Toolstat anyway"}</button>
      </div>
      <p className="maker">Made by MO and The Monkeys</p>
    </main>
  );
}
