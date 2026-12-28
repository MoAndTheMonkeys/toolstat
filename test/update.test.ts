// The app's own update: what it offers, that only a whole, right file is installed, and what the person sees.
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { macTarget } from "../src/main/former-name";
import { parseSums, releaseFiles, SIGNATURE, signedSums, SUMS, updateFile, type InstallKind } from "../src/main/release";
import { installKind, macSwap, newerRelease, openAfterExit, Updater, type UpdaterOptions } from "../src/main/update";
import type { UpdateState } from "../src/shared/types";

Object.assign(globalThis, { window: { toolstat: {} } });
const { UpdateBar } = await import("../src/renderer/src/App");

const KINDS: InstallKind[] = ["windows", "mac", "deb", "appimage"];
const body = Buffer.from("the new app"), sum = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const { privateKey, publicKey } = generateKeyPairSync("ed25519"), key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
const signed = (sums: string) => sign(null, Buffer.from(sums), privateKey).toString("hex");
const listOf = (version: string, b = body) => releaseFiles(version).map((name) => `${sum(b)}  ${name}\n`).join("");
const release = (version: string, url = "http://x/", files = [...releaseFiles(version), SUMS, SIGNATURE]) => ({ tag_name: `v${version}`, body: "## Changes\n\n- It updates itself.\n- More.", html_url: "https://example.com/r", assets: files.map((name) => ({ name, size: body.length, browser_download_url: url + name })) });

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); vi.unstubAllGlobals(); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "toolstat-update-")); undo.push(() => rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d; };

/** An installed AppImage 1.1.0 whose releases are answered by `reply`, with `sums` as the list of sums and `signature` beside it. */
async function setup(reply: (base: string) => { status: number; json?: unknown }, pending: string | null = null, wait: () => Promise<void> | null = () => null, sums = listOf("1.2.0"), signature = signed(sums), { file, ...o }: Partial<UpdaterOptions> & { file?: (s: ServerResponse) => void } = {}) {
  const dir = tmp(), appImage = join(dir, "Toolstat.AppImage"), seen: UpdateState[] = [], quits: boolean[] = [];
  let saved = pending;
  writeFileSync(appImage, "the old app");
  const server: Server = createServer(async (q, s) => {
    if (q.url !== "/latest" && file && ![`/${SUMS}`, `/${SIGNATURE}`].includes(q.url!)) return file(s);
    if (q.url !== "/latest") return void s.end(q.url === `/${SUMS}` ? sums : q.url === `/${SIGNATURE}` ? signature : body);
    await wait();
    const r = reply(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    s.writeHead(r.status).end(JSON.stringify(r.json ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  undo.push(() => { server.closeAllConnections(); server.close(); });
  const u = new Updater({ current: "1.1.0", kind: "appimage", exe: appImage, appImage, dir: join(dir, "update"), feed: `http://127.0.0.1:${(server.address() as AddressInfo).port}/latest`, key, pending: { read: () => saved, write: async (v) => { saved = v; } }, onChange: (s) => seen.push(s), quit: (r) => quits.push(r), log: () => {}, ...o });
  return { u, dir, seen, quits, app: () => readFileSync(appImage, "utf8"), saved: () => saved };
}

it("offers only a newer release that holds this computer's file and the signed sums", () => {
  for (const kind of KINDS) expect(newerRelease(release("1.2.0"), "1.1.9", kind)).toMatchObject({ version: "1.2.0", note: "It updates itself.", asset: { name: updateFile(kind, "1.2.0") } });
  expect(newerRelease(release("1.2.0"), "1.2.0", "windows")).toBeNull();
  expect(newerRelease(release("1.2.0"), "1.10.0", "windows")).toBeNull();
  expect(newerRelease(release("1.2.0", "", [...releaseFiles("1.2.0"), SUMS]), "1.1.0", "windows"), "no signature, no offer").toBeNull();
  expect(newerRelease({ ...release("1.3.0"), assets: release("1.2.0").assets }, "1.1.0", "mac"), "an older release's files under a newer tag").toBeNull();
  expect(newerRelease({ ...release("1.2.0"), assets: [] }, "1.1.0", "mac"), "a release still missing this system's file").toBeNull();
  for (const bad of [null, [], {}, { tag_name: "v1.2.0-rc.1", assets: [] }, "x"]) expect(newerRelease(bad, "1.1.0", "mac")).toBeNull();
});

it("trusts a list of sums only as the release key signed it", () => {
  const list = listOf("1.2.0"), good = signed(list);
  expect(signedSums(list, `${good}\n`, key)?.get(updateFile("mac", "1.2.0"))).toBe(sum(body));
  expect(signedSums(list.replace("a", "b"), good, key), "a changed list").toBeNull();
  expect(signedSums(list, good), "another key's signature, checked with the app's own").toBeNull();
  for (const bad of ["", "00", good.slice(2), good.toUpperCase()]) expect(signedSums(list, bad, key)).toBeNull();
  for (const bad of ["", "no sums here", `${list}${list}`, `${sum(body)}  ../evil\n`]) expect(parseSums(bad)).toBeNull();
});

it("knows how this copy was installed, and which copies cannot replace themselves", () => {
  expect(installKind("win32", join("C:", "p", "Toolstat.exe"), {}, () => true)).toBe("windows");
  expect(installKind("win32", join("C:", "p", "Toolstat.exe"), {}, () => false), "an unpacked copy").toBeNull();
  expect(installKind("darwin", "/Applications/Toolstat.app/Contents/MacOS/Toolstat", {})).toBe("mac");
  expect(installKind("darwin", "/private/var/folders/x/AppTranslocation/y/d/Toolstat.app/Contents/MacOS/Toolstat", {})).toBeNull();
  expect(installKind("darwin", "/Volumes/Toolstat/Toolstat.app/Contents/MacOS/Toolstat", {})).toBeNull();
  expect(installKind("linux", "/opt/Toolstat/toolstat", {})).toBe("deb");
  expect(installKind("linux", "/tmp/.mount_x/toolstat", { APPIMAGE: "/apps/Toolstat.AppImage", APPDIR: "/tmp/.mount_x" })).toBe("appimage");
  const other = { APPIMAGE: "/apps/Other.AppImage", APPDIR: "/tmp/.mount_other" };
  expect(installKind("linux", "/opt/Toolstat/toolstat", other), "started from another AppImage program's terminal").toBe("deb");
  expect(installKind("linux", "/src/toolstat", other)).toBeNull();
});

it("waits for the person, then downloads, checks, installs and opens again", async () => {
  const t = await setup((base) => ({ status: 200, json: release("1.2.0", base) }));
  await t.u.start();
  expect(t.u.state).toMatchObject({ phase: "ready", version: "1.2.0", problem: null });
  expect(t.app()).toBe("the old app");
  await t.u.install();
  expect(t.app()).toBe("the new app");
  expect(t.quits).toEqual([true]);
  expect(t.saved()).toBe("1.2.0");
  expect(t.seen.map((s) => s.phase)).toEqual(["ready", "downloading", "installing"]);
});

it("installs nothing when the download is not the file the release key signed", async () => {
  const t = await setup((base) => ({ status: 200, json: release("1.2.0", base) }), null, undefined, listOf("1.2.0", Buffer.from("other")));
  await t.u.start();
  await t.u.install();
  expect(t.app()).toBe("the old app");
  expect(t.quits).toEqual([]);
  expect(t.saved()).toBeNull();
  expect(t.u.state).toMatchObject({ phase: "ready", problem: "The download was damaged, so it was not installed." });
});

it("does not offer a release someone else signed, and says so", async () => {
  const t = await setup((base) => ({ status: 200, json: release("1.2.0", base) }), null, undefined, listOf("1.2.0"), "0".repeat(128));
  await t.u.start();
  expect(t.u.state).toMatchObject({ phase: "idle", version: null, problem: "Toolstat 1.2.0 is on GitHub, but it is not signed with Toolstat's key, so it is not offered." });
  await t.u.install();
  expect(t.app()).toBe("the old app");
});

it("says at the next start that an update did not install, and offers it again", async () => {
  const t = await setup((base) => ({ status: 200, json: release("1.2.0", base) }), "1.2.0");
  await t.u.start();
  expect(t.u.state).toMatchObject({ phase: "ready", problem: "Toolstat 1.2.0 did not install." });
  expect(t.saved()).toBeNull();
  const ok = await setup((base) => ({ status: 200, json: release("1.1.0", base) }), "1.1.0");
  await ok.u.start();
  expect(ok.u.state).toMatchObject({ phase: "idle", problem: null });
});

const available = (base: string) => ({ status: 200, json: release("1.2.0", base) });
it("gives up a download that stands still, so the person can try again", async () => {
  const t = await setup(available, null, undefined, undefined, undefined, { stallMs: 300, file: (s) => { s.writeHead(200, { "content-length": body.length }); s.write(body.subarray(0, 4)); } });
  await t.u.start();
  await t.u.install();
  expect(t.u.state).toMatchObject({ phase: "ready", problem: "The update did not finish. Nothing was changed." });
  expect(t.app()).toBe("the old app");
}, 5000);

it("keeps a slow download that still moves", async () => {
  const piece = Buffer.alloc(100_000, "new "), pieces = 8;
  const t = await setup(available, null, undefined, listOf("1.2.0", Buffer.concat(Array(pieces).fill(piece))), undefined, { stallMs: 900, file: async (s) => {
    s.writeHead(200, { "content-length": piece.length * pieces });
    for (let i = 0; i < pieces; i++) { s.write(piece); await new Promise((r) => setTimeout(r, 300)); }
    s.end();
  } });
  await t.u.start();
  await t.u.install();
  expect(t.app().slice(0, 4)).toBe("new ");
  expect(t.quits).toEqual([true]);
});

it("leaves nothing beside the app when the new file cannot take its place", async () => {
  const t = await setup(available), image = join(t.dir, "Toolstat.AppImage");
  await t.u.start();
  rmSync(image);
  mkdirSync(image); // a file cannot be moved over a folder, as over an app that may not be replaced
  await t.u.install();
  expect(t.u.state).toMatchObject({ phase: "ready", problem: "The update did not finish. Nothing was changed." });
  expect(existsSync(`${image}.new`)).toBe(false);
});

it("asks for everything through the network it is given", async () => {
  const web = vi.fn(fetch), t = await setup(available, null, undefined, undefined, undefined, { fetch: web });
  vi.stubGlobal("fetch", () => { throw new Error("not the way out"); });
  await t.u.start();
  await t.u.install();
  expect(t.app()).toBe("the new app");
  expect(web).toHaveBeenCalledTimes(4);
});

it("a check still waiting when Update is pressed changes nothing", async () => {
  let hold: Promise<void> | null = null, answer = () => {};
  const t = await setup((base) => ({ status: 200, json: release("1.2.0", base) }), null, () => hold);
  await t.u.start();
  hold = new Promise((r) => { answer = r; });
  const late = t.u.check(), done = t.u.install();
  expect(t.u.state.phase).toBe("downloading");
  answer();
  await late;
  expect(["downloading", "installing"]).toContain(t.u.state.phase);
  await t.u.install(); // a second press does nothing
  await done;
  expect(t.quits).toEqual([true]);
  expect(t.app()).toBe("the new app");
});

it("an Update pressed before the check at start keeps its download", async () => {
  const t = await setup((base) => ({ status: 200, json: release("1.2.0", base) }));
  await t.u.check();
  await Promise.all([t.u.install(), t.u.start()]);
  expect(t.app()).toBe("the new app");
  expect(t.saved()).toBe("1.2.0");
});

it("a failed check says so and leaves the app as it was", async () => {
  const t = await setup(() => ({ status: 503 }));
  await t.u.start();
  expect(t.u.state).toMatchObject({ phase: "idle", version: null, problem: "Toolstat couldn't reach GitHub to look for an update." });
});

it("finds nothing while nothing is released", async () => {
  const t = await setup(() => ({ status: 404 }));
  await t.u.start();
  expect(t.u.state).toMatchObject({ phase: "idle", version: null, problem: null });
});

it.skipIf(process.platform === "win32")("the Mac swap puts the new app in place, or the old one back", () => {
  const swap = (withNew: boolean, path = process.env.PATH, to = "Toolstat.app") => {
    const d = tmp(), app = join(d, "Toolstat.app"), next = join(d, "new.app"), old = join(d, "old.app");
    mkdirSync(app); writeFileSync(join(app, "v"), "old");
    if (withNew) { mkdirSync(next); writeFileSync(join(next, "v"), "new"); }
    writeFileSync(join(d, "swap.sh"), macSwap);
    // Process 999999999 has ended; `true` stands in for opening the app.
    execFileSync("/bin/sh", [join(d, "swap.sh"), "999999999", next, app, old, "true", join(d, to)], { stdio: "ignore", env: { ...process.env, PATH: path } });
    return [existsSync(join(d, to)) && readFileSync(join(d, to, "v"), "utf8"), existsSync(old), ...(to === "Toolstat.app" ? [] : [existsSync(app)])];
  };
  expect(swap(true)).toEqual(["new", false]);
  expect(swap(false)).toEqual(["old", false]);
  expect(swap(true, undefined, "Renamed.app"), "the new app under its new name, and no old one").toEqual(["new", false, false]);
  expect(swap(false, undefined, "Renamed.app"), "the old app back under its old name").toEqual([false, false, true]);
  // Only the first move works: neither the new app nor the old one can be put in place.
  const bin = tmp();
  writeFileSync(join(bin, "mv"), `#!/bin/sh\n[ -e "${bin}/used" ] && exit 1\n: > "${bin}/used"\nexec /bin/mv "$@"\n`);
  chmodSync(join(bin, "mv"), 0o755);
  expect(swap(true, bin + delimiter + process.env.PATH), "the old app is kept where it was moved").toEqual([false, true]);
});

it.skipIf(process.platform === "win32")("the AppImage opens again once the app has ended, not before, with what it was started with", async () => {
  const d = tmp(), image = join(d, "My Apps $1.AppImage"), said = join(d, "said");
  writeFileSync(image, `#!/bin/sh\nkill -0 $APP 2>/dev/null && echo early > "${said}" || printf '%s|' "$@" > "${said}"\n`);
  chmodSync(image, 0o755);
  const app = spawn("sleep", ["1"]);
  vi.stubEnv("APP", String(app.pid));
  await openAfterExit(app.pid!, image, ["--no-sandbox", "two words"]);
  await vi.waitFor(() => expect(readFileSync(said, "utf8")).toBe("--no-sandbox|two words|"), { timeout: 5000 });
  vi.unstubAllEnvs();
});

it("a Mac copy still in Usageboard.app moves to Toolstat.app, and any other keeps its place", () => {
  expect(macTarget("/Applications/Usageboard.app", () => false)).toBe(join("/Applications", "Toolstat.app"));
  expect(macTarget("/Applications/Usageboard.app", () => true), "never over another app").toBe("/Applications/Usageboard.app");
  expect(macTarget("/Applications/My Toolstat.app", () => false)).toBe("/Applications/My Toolstat.app");
});

it("the bar asks for Update, shows progress without buttons, and offers a way on after a failure", () => {
  const u: UpdateState = { phase: "ready", version: "1.2.0", note: "It updates itself.", page: "https://example.com/r", percent: 0, checkedAt: 1, problem: null };
  const html = (p: Partial<UpdateState>) => renderToStaticMarkup(createElement(UpdateBar, { u: { ...u, ...p }, later: () => {} }));
  expect(html({})).toMatch(/Toolstat 1\.2\.0 is ready\..*It updates itself\..*>Update<.*>Later</);
  expect(html({ phase: "downloading", percent: 40 })).toContain("40%");
  expect(html({ phase: "downloading" })).not.toContain("<button");
  expect(html({ problem: "The download failed. Nothing was changed." })).toMatch(/The download failed.*>Try again<.*href="https:\/\/example\.com\/r"/);
});
