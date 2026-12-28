// The CLIProxyAPI hub on Settings, Accounts. Its management key is typed here once and sent to the main process;
// it is never shown again or kept in the window.
import { useState } from "react";
import { TOOL_NAMES, type AppSnapshot, type SaveHubResult, type ToolLimitStatus } from "@shared/types";
import { api } from "./app-state";
import { fmtAgo } from "./ui";

const hubReadState = (st: ToolLimitStatus | undefined): string => {
  const last = st?.lastAttempt;
  if (st?.checking) return "Checking…";
  if (!last) return "Not checked yet";
  if (last.state.kind === "signed-out") return "Signed out on the hub";
  return last.state.kind === "rows" ? "Read" : last.state.kind === "error" ? "Couldn't read" : "No limit reading";
};

/** The CLIProxyAPI hub on Settings, Limits: its address and key are checked first and saved only when it lists its accounts. */
export function HubSettings({ snap, toast }: { snap: Pick<AppSnapshot, "hub" | "limits">; toast: (m: string) => void }) {
  const hub = snap.hub;
  const connected = !!hub.url && !!hub.keyLast4;
  const [entering, setEntering] = useState(false);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [req, setReq] = useState<string | null>(null);
  const open = !connected || entering;
  const save = async () => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setReq(id); setBusy(true); setMsg(null);
    const r: SaveHubResult = await api.saveHub(url, key, id).catch(() => ({ ok: false, reason: "Couldn't connect to the hub." }));
    setBusy(false); setKey(""); setReq(null);
    if (r.ok) { setEntering(false); setUrl(""); setMsg(null); toast(`Connected to the hub: ${r.accounts} account${r.accounts === 1 ? "" : "s"}.`); }
    else setMsg(`${r.reason} ${connected ? "The previous connection is still in use." : "Nothing was saved."}`);
  };
  // Cancel while the hub is being checked: the main process drops the key, so a late answer can't store it.
  const cancel = () => { if (req) void api.cancelHub(req); setReq(null); setEntering(false); setKey(""); setMsg(busy ? "Cancelled; the key was not saved." : null); };
  return (
    <div className="srow">
      <div>
        <div className="t">CLIProxyAPI hub {connected ? <span className="badge live">Connected</span> : <span className="badge">Not connected</span>}</div>
        <div className="d">{connected
          ? <>Connected to <code>{hub.url}</code> · key …{hub.keyLast4} · {hub.accounts.length} account{hub.accounts.length === 1 ? "" : "s"}{hub.checkedAt ? ` · listed ${fmtAgo(Date.now() - hub.checkedAt)}` : ""}.</>
          : "Reads the limits of each account your hub lists. Enter its address and management key; nothing is saved unless the hub lists its accounts with that key."}</div>
        <div className="d">Meta accounts are read from Muse itself.</div>
        {connected && hub.accounts.map((a) => <div key={a.source} className="d">{TOOL_NAMES[a.tool]}{a.name && ` · ${a.name}`}: {hubReadState(snap.limits[a.source])}</div>)}
        {hub.error && <div className="d" role="alert" style={{ color: "var(--bad)" }}>{hub.error}</div>}
        {open && (
          <div className="keyform">
            <input className="s" type="url" autoComplete="off" spellCheck={false} aria-label="Hub address" placeholder="https://your-hub:8317" value={url} onChange={(e) => setUrl(e.target.value)} />
            <input className="s" type="password" autoComplete="off" spellCheck={false} aria-label="Hub management key" placeholder="Management key" value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && url.trim() && key.trim() && !busy) void save(); if (e.key === "Escape") cancel(); }} />
            <button className="btn primary" disabled={!url.trim() || !key.trim() || busy} onClick={() => void save()}>{busy ? "Checking…" : "Check and connect"}</button>
            <button className="btn ghost" onClick={cancel}>Cancel</button>
          </div>
        )}
        {msg && <div className="d" role="alert" style={{ color: "var(--bad)" }}>{msg}</div>}
      </div>
      <span style={{ display: "inline-flex", gap: 6 }}>
        {connected && !entering && <button className="btn" onClick={() => { setUrl(hub.url ?? ""); setMsg(null); setEntering(true); }}>Replace…</button>}
        {(hub.url || hub.keyLast4) && !entering && <button className="btn ghost" onClick={() => { if (window.confirm("Remove the hub and its management key from this computer?")) void api.removeHub().then(() => toast("Hub removed."), () => toast("Couldn't remove the hub on this computer.")); }}>Remove</button>}
      </span>
    </div>
  );
}
