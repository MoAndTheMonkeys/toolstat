// The person's hub while the app runs: its saved address and key, the accounts it lists, and connecting or removing it.
import { createHmac } from "node:crypto";
import type { HubState, LimitReading, LimitSourceId, LimitState, SaveHubResult } from "@shared/types";
import type { KeyStore } from "../accounts/keystore";
import type { Log } from "../log";
import { hubReason, hubRetryMs, listHubAccounts, parseHubUrl, readHubAccount, savedHubEntries, type Hub, type HubEntry, type HubFetch } from "./hub";

export interface HubOptions {
  keys: KeyStore;
  url: () => string | null;
  /** Saves the address in the settings; rejects when it can't. */
  setUrl: (url: string | null) => Promise<void>;
  /** The sources with readings in limits.json: the hub's are drawn from them until the hub lists its accounts. */
  saved: string[];
  hashKey: () => Buffer;
  /** `accounts` is true when the listed accounts differ from before. */
  onChange: (accounts: boolean) => void;
  log?: Log;
  fetch?: HubFetch;
}

export class HubConnection {
  entries: HubEntry[];
  /** The first list; a check waits for it, so a seeded account isn't marked failed while the hub is answering. */
  listed: Promise<void> = Promise.resolve();
  private check: Pick<HubState, "checkedAt" | "error"> = { checkedAt: null, error: null };
  private fails = 0;
  /** Bumped by each list, connect and remove, so a list that answers late never replaces a newer state. */
  private gen = 0;
  private listedUrl: string | null;
  /** The latest connect request; a cancelled or older one never stores its key. */
  private saving: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: HubOptions) {
    const url = o.url();
    this.listedUrl = url;
    this.entries = url && o.keys.has(url) ? savedHubEntries(o.saved) : [];
  }

  state(): HubState {
    const url = this.o.url();
    return { url, keyLast4: this.o.keys.list().find((k) => k.url === url)?.last4 ?? null, accounts: this.entries.map(({ source, tool, name }) => ({ source, tool, name })), ...this.check };
  }

  /** Connected, with no list yet in this run: saved readings of its accounts are still wanted. */
  get unlisted(): boolean { return !!this.o.url() && !this.check.checkedAt; }

  private async hub(): Promise<Hub | null> {
    const url = this.o.url(), key = url ? await this.o.keys.get(url) : null;
    return url && key ? { url, key } : null;
  }

  private set(entries: HubEntry[], check: typeof this.check): void {
    if (entries.length && entries !== this.entries) {
      // An index belongs to one hub and may be reassigned there. Keep legacy row ids for the original
      // account, and key new ones by hub and sign-in without saving an address or email in the id.
      const url = this.o.url(), key = this.o.hashKey(), old = new Map(this.entries.map((a) => [a.source, a]));
      for (const a of entries) {
        const prev = old.get(a.source);
        if (url === this.listedUrl && prev && (prev.seeded || (prev.email === a.email && prev.chatgptAccountId === a.chatgptAccountId && prev.projectId === a.projectId))) continue;
        const id = createHmac("sha256", key).update(JSON.stringify([url, a.source, a.email, a.chatgptAccountId, a.projectId])).digest("hex").slice(0, 24);
        a.source = `hub:${a.tool}:${id}`;
      }
    }
    this.listedUrl = this.o.url();
    const changed = entries.map((a) => a.source).join("\n") !== this.entries.map((a) => a.source).join("\n");
    this.entries = entries;
    this.check = check;
    this.o.onChange(changed);
  }

  /** Lists the accounts now and from then on at the limit interval, sooner after a failure. */
  start(intervalMin: () => number): void {
    const loop = () => { const run = this.sync(); void run.finally(() => setTimeout(loop, hubRetryMs(this.fails, intervalMin())).unref()); return run; };
    this.listed = loop();
  }

  /** The hub's account list: an account removed or switched off there stops being read; a failed list keeps the last one. */
  private async sync(): Promise<void> {
    const gen = ++this.gen, hub = await this.hub();
    if (gen !== this.gen) return; // connected or removed while macOS asked for a password
    if (!hub) return this.set([], { checkedAt: null, error: this.o.url() ? "This computer can't read the saved hub key. Replace it." : null });
    try {
      const entries = await listHubAccounts(hub, this.o.fetch);
      if (gen === this.gen) { this.fails = 0; this.set(entries, { checkedAt: Date.now(), error: null }); }
    } catch (e) {
      this.o.log?.write("warn", "hub-list", { error: (e as Error).message });
      if (gen === this.gen) { this.fails++; this.set(this.entries, { checkedAt: this.check.checkedAt, error: hubReason(e) }); }
    }
  }

  async read(source: LimitSourceId, signal?: AbortSignal): Promise<{ state: LimitState; account?: LimitReading["account"] }> {
    const hub = await this.hub(), a = this.entries.find((e) => e.source === source);
    return a && hub && hub.url === this.listedUrl ? readHubAccount(hub, a, this.o.hashKey(), signal, this.o.fetch) : { state: { kind: "error", detail: "Toolstat isn't connected to the hub." } };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => {});
    return run;
  }

  /** Checks the address and key by listing the hub's accounts, then saves them; nothing is saved otherwise. */
  async connect(address: unknown, key: unknown, requestId: unknown): Promise<SaveHubResult> {
    if (typeof key !== "string" || typeof requestId !== "string") return { ok: false, reason: "Not available." };
    const url = parseHubUrl(address);
    if (!url) return { ok: false, reason: "Enter the hub's address starting with https://, with no user name or password in it. Plain http:// works only for a hub on this computer." };
    this.saving = requestId;
    return this.serial(async () => {
      const { keys, log } = this.o, wanted = () => this.saving === requestId;
      let entries: HubEntry[] = [];
      const r = await keys.save(url, key, async (k) => {
        try { entries = await listHubAccounts({ url, key: k }, this.o.fetch); return { ok: true, reason: undefined }; }
        catch (e) { return { ok: false, reason: (e as Error).message }; }
      }, wanted);
      if (wanted()) this.saving = null;
      if (!r.stored) return { ok: false, reason: r.reason ?? r.result?.reason ?? "Couldn't save the key." };
      if (url !== this.o.url()) {
        try { await this.o.setUrl(url); }
        catch { await keys.remove(url); return { ok: false, reason: "Couldn't save the hub's address on this computer." }; }
      }
      for (const k of keys.list()) if (k.url !== url) await keys.remove(k.url);
      this.gen++;
      this.set(entries, { checkedAt: Date.now(), error: null });
      log?.write("info", "hub-connected", { accounts: entries.length });
      return { ok: true, accounts: entries.length };
    });
  }

  cancel(requestId: unknown): void { if (this.saving === requestId) this.saving = null; }

  remove(): Promise<void> {
    this.saving = null;
    return this.serial(async () => {
      for (const k of this.o.keys.list()) await this.o.keys.remove(k.url);
      await this.o.setUrl(null);
      this.gen++;
      this.set([], { checkedAt: null, error: null });
    });
  }
}
