// Limits: latest readings only, separate from history. One bar style and one width for every window and
// every account. A source with no reading says why, with what to do about it. The heartbeat underneath shows
// which models are working.
import { heartbeat, LIVE_MS, type Beat } from "@shared/dashdata";
import { readAtText } from "@shared/limit-freshness";
import { paceWarns } from "@shared/limit-pace";
import { type Action, chipName, hideWindows, limitHidden, limitLines, nextStep, paceText, readAtOf, readState, resetParts, resetSinceRead, shortLimitLabel, shortToolName, SKYDIVE_SHARES } from "@shared/limit-rows";
import { fmtTokens } from "@shared/query";
import { commandLine, TOOLS } from "@shared/tool-table";
import { TOOL_IDS, TOOL_NAMES, type AppSnapshot, type LimitSourceId, type LimitToolId, type UsageRecord } from "@shared/types";
import { api } from "../app-state";
import { fmtAgo, fmtDuration, Glyph, TOOL_COLOR } from "../ui";
import { useEffect, useState, type ReactNode } from "react";
import type { Colorer, Namer } from "../dash/charts";

interface RowProps {
  who: ReactNode;
  /** The full name for the meter and the hover, such as "Claude Code Weekly, all models". */
  label: string;
  /** More about the limit, for the name's hover. */
  about?: string;
  left: number | null;
  color: string;
  big: string;
  small: string;
  title: string;
  dim?: boolean;
  low?: boolean;
  /** A further window of the tool above: its line shows only the window's name. */
  rep?: boolean;
  /** Why the reading is grey, for the meter's name. */
  note?: string | null;
  /** A money limit's amounts, shown in place of the bar, such as "$250.00 of $250.00 used". */
  amount?: string;
  why?: string;
  check?: ReactNode;
}

/** One limit as one line: who, remaining bar, percent left, and a countdown with the details on hover. */
function Row({ who, label, about, left, color, big, small, title, dim, low, rep, note, amount, why, check }: RowProps) {
  const said = why ? `${amount} · ${why}` : amount;
  return (
    <div className={`lrow ${dim ? "dim" : ""} ${low ? "low" : ""} ${rep ? "rep" : ""}`}>
      <span className="lwho" title={about ? `${label}. ${about}.` : label}>{who}</span>
      {amount ? <span className={`ltag amount ${left == null ? "wide" : ""}`} title={said} aria-label={`${label}: ${said}${note ? `, ${note}` : ""}`}>{amount}</span> : (
        <div className="lbar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={left ?? undefined} aria-label={`${label}: ${left == null ? "not reported" : `${Math.round(left)}% left`}${note ? `, ${note}` : ""}`}>
          {left != null && <i style={{ width: `${left}%`, background: dim ? "var(--muted)" : color }} />}
        </div>
      )}
      {!(amount && left == null) && <span className="pct num">{left == null ? "–" : `${Math.round(left)}%`}</span>}
      <span className="lreset" title={title}><b className="num">{big}</b><small>{small}</small></span>
      {check !== undefined && <span className="lcheckcell">{check}</span>}
    </div>
  );
}

/** A widget's one line for a source with no reading or a failed check: a few words, and the whole sentence on hover. */
const Brief = ({ short, full }: { short: string; full: string }) => <span className="lstep brief" title={full}><span>{short}</span></span>;

/** A source's next step: one sentence and its buttons. */
function Step({ snap, source, text, actions, refresh }: { snap: AppSnapshot; source: LimitSourceId; text: string; actions: Action[]; refresh: (s: LimitSourceId) => void }) {
  const [said, setSaid] = useState<string | null>(null);
  // An answer to a button belongs to the state it was pressed in: a new state replaces it.
  useEffect(() => setSaid(null), [text]);
  const act = async (a: Action) => {
    if (a.do === "retry") { setSaid(null); return refresh(source); }
    if (a.do === "open") return void window.open(a.url);
    if (a.do === "copy") return navigator.clipboard.writeText(a.text).then(() => setSaid("Copied. Paste it in a terminal, then press Retry."), () => setSaid(`Run ${a.text} in a terminal.`));
    if (a.do === "hide") return void api.setSettings({ hiddenLimits: hideWindows(snap.settings.hiddenLimits ?? [], source, [], [], true) }).catch(() => setSaid("Couldn't save that on this computer."));
    const { ok } = await api.signIn(source).catch(() => ({ ok: false }));
    const at = snap.toolAccounts.find((x) => x.source === source), { homeVar, login } = TOOLS[at!.tool];
    setSaid(ok ? "Finish signing in in the window that opened. This row updates by itself." : `Couldn't open a terminal. Run ${commandLine(at!.tool, login!)} in one${at!.source === at!.tool ? "" : `, with ${homeVar} set to ${at!.dir}`}.`);
  };
  return (
    <span className="lstep">
      <span role={said ? "status" : undefined}>{said ?? text}</span>
      {actions.map((a) => <button key={a.do} className={`btn ${a.do === "hide" || a.do === "retry" ? "ghost" : ""}`} aria-label={`${a.label}: ${TOOL_NAMES[snap.limits[source].tool]}`} onClick={() => void act(a)}>{a.label}</button>)}
    </span>
  );
}

function Warn({ why }: { why?: string | null }) {
  return why ? <span className="lwarn" title={why} aria-label={why}>!</span> : null;
}

/** `bare` leaves the tool's name to its glyph, so a narrow widget keeps room for the account and the window; `rep` leaves the account to the line above too. `also` is the first to give way when the name is short of room. */
function Who({ tool, account, win, also, warn, checking, bare, rep }: { tool: LimitToolId; account?: string; win?: string; also?: string; warn?: string | null; checking?: boolean; bare?: boolean; rep?: boolean }) {
  return <><Glyph tool={tool} /><Warn why={warn} />{checking && <span className="lspin" title="Checking…" aria-label="Checking" />}<span className={bare || rep ? "sr" : "ltname"}>{shortToolName(tool)}</span>{account && <span className={rep ? "sr" : "lacct"} title={chipName(account) === account ? undefined : account}>{chipName(account)}</span>}{win && <span className="lwin">{win}</span>}{also && <span className="lalso">{also}</span>}</>;
}

/** One tool's windows, used by the Limits page and the Limits widget. */
export function ToolLimits({ snap, id, source, account, now, compact, refresh }: { snap: AppSnapshot; id: LimitToolId; source: LimitSourceId; account?: string; now: number; compact?: boolean; refresh?: (s: LimitSourceId) => void }) {
  const st = snap.limits[source];
  const name = account ? `${TOOL_NAMES[id]} (${account})` : TOOL_NAMES[id];
  const good = st.lastGood, last = st.lastAttempt;
  // The last check is never older than the last good one; their times can say otherwise after the clock was set back.
  const newer = last && good && last.state.kind !== "rows" ? last.state : null;
  const failedSinceGood = !!newer;
  const pending = newer?.kind === "no-limits" && newer.transient ? newer.detail : null;
  // Muse's service answers empty between sessions; a reading with a window still running stays good.
  const between = !!pending && good?.state.kind === "rows" && good.state.windows.some((w) => w.resetsAt != null && w.resetsAt > now);
  // Checks are at most an hour apart, or one interval when that is longer: twice that means they have not been landing.
  const stale = good ? now - good.observedAt > 2 * Math.max(60, snap.settings.limitIntervalMin) * 60e3 : false;
  const replaced = !!newer && newer.kind !== "error" && !pending;
  const hidden = snap.settings.hiddenLimits ?? [];
  const windows = good?.state.kind === "rows" && !replaced ? good.state.windows.filter((w) => !limitHidden(hidden, source, w.id)) : [];
  const shown = good && !replaced;
  const age = shown ? `${readAtText(good)}, ${fmtAgo(now - good.observedAt)}` : "";
  const kept = windows.length && good ? ` Showing the reading from ${fmtAgo(now - good.observedAt)}.` : "";
  const warn = !shown || between ? null : pending ? `${pending}${kept}` : failedSinceGood ? `Latest check failed.${kept}` : stale ? `Saved reading from ${fmtAgo(now - good.observedAt)}: checks have not been landing.` : null;
  const check = refresh && !compact
    ? <button className={`btn ghost lcheck ${st.checking ? "spin" : ""}`} aria-disabled={st.checking} aria-label={st.checking ? `Checking ${name}` : `Check ${name} now`} title={st.checking ? "Checking…" : "Check now"} onClick={() => { if (!st.checking) refresh(source); }}>↻</button>
    : undefined;
  const spacer = check === undefined ? undefined : null;
  const spinning = st.checking && check === undefined;
  const bare = compact && !!account;
  const step = last && last.state.kind !== "rows" ? nextStep(source, last.state) : null;
  if (!windows.length) {
    const none = shown ? `${TOOL_NAMES[id]} reported no limit windows.` : st.nextCheckAt != null && st.nextCheckAt <= now + 60e3 ? "Not checked yet. Toolstat asks within a minute." : "Not checked yet.";
    return (
      <section className="ltool"><div className="lrow stepped">
        <span className="lwho"><Who tool={id} account={account} bare={bare} /></span>
        {compact || !refresh ? <Brief short={shown ? "No limits reported" : readState(st)} full={step?.text ?? none} />
          : <Step snap={snap} source={source} text={st.checking ? "Checking…" : step?.text ?? none} actions={st.checking ? [] : step?.actions ?? [{ do: "retry", label: "Retry" }, { do: "hide", label: "Hide" }]} refresh={refresh} />}
      </div></section>
    );
  }
  return (
    <section className="ltool">
      {windows.map((w, i) => {
        const live = w.resetsAt == null || w.resetsAt > now, readAt = readAtOf(good!), gone = resetSinceRead(w, readAt, now);
        const left = w.usedPercent == null || gone ? null : Math.max(0, 100 - w.usedPercent);
        const r = resetParts(gone ? { ...w, note: undefined } : w, now), pace = live ? paceText(w.pace, now) : "";
        return <Row key={w.id} who={<Who tool={id} account={account} win={shortLimitLabel(w.label, windows.map((x) => x.label))} also={w.skydive && !compact ? "incl. Skydive" : undefined} warn={i === 0 ? warn : null} checking={i === 0 && spinning} bare={bare} rep={i > 0} />} rep={i > 0} label={`${name} ${w.label}`} about={w.skydive && SKYDIVE_SHARES} left={left} color={TOOL_COLOR[id]} big={r.big} small={r.small} title={[r.full, pace, age].filter(Boolean).join(" · ")} dim={!!warn} note={warn} low={left != null && (left <= 20 || (live && paceWarns(w, readAt)))} amount={gone ? "Reset: waiting for a new reading" : w.note} why={gone ? undefined : w.why} check={i === 0 ? check : spacer} />;
      })}
      {warn && !st.checking && refresh && !compact && <div className="lrow stepped"><Step snap={snap} source={source} text={failedSinceGood && step && !pending ? `${step.text}${kept}` : warn} actions={(step?.actions ?? []).filter((a) => a.do !== "hide" && a.do !== "retry")} refresh={refresh} /></div>}
    </section>
  );
}

/** A line for each model with a response in the last 60 minutes; live when the last one is under 5 minutes old. */
export function Heartbeat({ records, now, name, color, hideNames, max = 8 }: { records: UsageRecord[]; now: number; name: Namer; color: Colorer; hideNames?: boolean; max?: number }) {
  const beats = heartbeat(records, now).slice(0, max);
  if (!beats.length) return <p className="faint lnone">No model has recorded a response on this computer in the last hour.</p>;
  return (
    <div className="beats">
      {beats.map((b) => <BeatRow key={b.model} b={b} now={now} name={name} color={color} hideNames={hideNames} />)}
    </div>
  );
}

function BeatRow({ b, now, name, color, hideNames }: { b: Beat; now: number; name: Namer; color: Colorer; hideNames?: boolean }) {
  const c = color("model", b.model);
  const max = Math.max(1, ...b.minutes);
  return (
    <div className={`beat ${b.live ? "live" : ""}`} title={`${name("model", b.model)}: last response ${fmtAgo(now - b.last)}, ${fmtTokens(b.minutes.reduce((x, y) => x + y, 0))} tokens in the last hour`}>
      <i className="dot" style={{ background: c }} aria-hidden="true" />
      <span className="lbl">{hideNames ? "" : name("model", b.model)}</span>
      <svg className="ekg" viewBox="0 0 60 20" preserveAspectRatio="none" aria-hidden="true">
        {b.minutes.map((v, i) => v ? <rect key={i} x={i + 0.15} y={20 - Math.max(1.5, (v / max) * 19)} width={0.7} height={Math.max(1.5, (v / max) * 19)} fill={c} /> : <rect key={i} x={i + 0.35} y={9.6} width={0.3} height={0.8} fill="var(--line-2)" />)}
      </svg>
      <span className="meta">{b.live ? `Live · ${b.recent} in 5 min` : `Last ${fmtAgo(now - b.last)}`}</span>
      <span className="sr">{b.live ? "working now" : "idle"}</span>
    </div>
  );
}

/** The tools not found on this computer, with where to get each. */
function AddTool({ snap, open }: { snap: AppSnapshot; open: boolean }) {
  const [busy, setBusy] = useState(false);
  const missing = TOOL_IDS.filter((t) => snap.tools[t] && !snap.tools[t].found);
  if (!missing.length) return null;
  return (
    <details className="ltool more addtool" open={open || undefined}>
      <summary>Add a tool</summary>
      <p className="faint">Not found on this computer. Install one, then check again.</p>
      <div className="chips">{missing.map((t) => <a key={t} className="btn" href={TOOLS[t].install} target="_blank" rel="noreferrer"><Glyph tool={t} />{TOOL_NAMES[t]}</a>)}
        <button className="btn ghost" disabled={busy} onClick={() => { setBusy(true); void api.rescan().finally(() => setBusy(false)); }}>{busy ? "Checking…" : "Check again"}</button></div>
    </details>
  );
}

export function LimitsView({ snap, now, refresh, name, color }: { snap: AppSnapshot; now: number; refresh: (s?: LimitSourceId) => void; name: Namer; color: Colorer }) {
  const next = Math.min(...Object.values(snap.limits).map((s) => s.nextCheckAt ?? Infinity));
  const lastRead = snap.history.lastScanAt;
  const lines = limitLines(snap), oldest = Math.min(...lines.map((l) => snap.limits[l.source].lastGood?.observedAt ?? Infinity));
  const looking = TOOL_IDS.some((t) => !snap.tools[t]);
  return (
    <div className="limits">
      <div className="lgrid">
        {!lines.length && <p className="faint lnone">{looking ? "Looking for your tools…" : snap.settings.hiddenLimits?.length ? "Every row here is turned off in Settings, Limits." : "No tool with plan limits was found on this computer."}</p>}
        {lines.map((l) => <ToolLimits key={l.source} snap={snap} id={l.tool} source={l.source} account={l.account} now={now} refresh={refresh} />)}
      </div>
      <AddTool snap={snap} open={!lines.length && !looking} />
      <section className="ltool heart">
        <header className="lhead"><h3>Heartbeat</h3><span className="faint lstatus">Live means a response in the last {LIVE_MS / 60e3} minutes{lastRead ? ` · history read ${fmtAgo(now - lastRead)}` : ""}</span></header>
        <Heartbeat records={snap.records} now={now} name={name} color={color} />
      </section>
      <p className="faint tiny">{Number.isFinite(next) ? `Next limit check ${next <= now ? "now" : `in ${fmtDuration(next - now)}`}. ` : ""}{Number.isFinite(oldest) ? `The oldest reading here is from ${fmtAgo(now - oldest)}. ` : ""}Limits are checked every {snap.settings.limitIntervalMin} min while you use this window, less often in the background. To bring back a row you hid, open Settings, Limits.</p>
    </div>
  );
}
