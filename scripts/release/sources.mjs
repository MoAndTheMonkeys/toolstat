#!/usr/bin/env node
// The source that belongs with a release. The LGPL asks for the source of its parts beside the installers that carry
// them, with what it takes to build them again; THIRD-PARTY-NOTICES.md says which parts those are.
//
//   node scripts/release/sources.mjs pack <folder>    fetch every source below and put them in one archive there
//   node scripts/release/sources.mjs check <folder>   the installers there hold exactly the versions packed here
//
// Every source is pinned by its SHA-256, and one that differs stops the release. When `check` fails after an update of
// Electron or electron-builder, find the new versions, pin them here and name them in THIRD-PARTY-NOTICES.md.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { releaseFiles, sourcesFile, updateFile } from "../../src/main/release.ts";

const ELECTRON = "44.9.0";
/** `url` is one file; `repo` is the named paths of a Git repository at one commit, as `git archive` writes them. */
const SOURCES = [
  { to: "linux-appimage-starter/fuse-3.15.0.tar.xz", sha256: "70589cfd5e1cff7ccd6ac91c86c01be340b227285c5e200baa284e401eea2ca0", url: "https://github.com/libfuse/libfuse/releases/download/fuse-3.15.0/fuse-3.15.0.tar.xz" },
  // Release 20251108, with its build scripts and its patch for libfuse.
  { to: "linux-appimage-starter/type2-runtime-20251108.tar.gz", sha256: "f5fec23be76e50e2445ed2d018bac49b367490fc483c62c4637e99ec705d27ba", url: "https://github.com/AppImage/type2-runtime/archive/dd6cebedcbddde9c82f89b011e8e1d40b6e43868.tar.gz" },
  { to: "linux-appimage-starter/squashfuse-0.5.2.tar.gz", sha256: "db0238c5981dabbd80ee09ae15387f390091668ca060a7bc38047912491443d3", url: "https://github.com/vasi/squashfuse/archive/0.5.2.tar.gz" },
  { to: "linux-appimage-starter/musl-1.2.5.tar.gz", sha256: "a9a118bbe84d8764da0ea0d28b3ab3fae8477fc7e4085d90102b8596fc7c75e4", url: "https://musl.libc.org/releases/musl-1.2.5.tar.gz" },
  { to: "linux-appimage-starter/zlib-1.3.1.tar.gz", sha256: "9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23", url: "https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz" },
  { to: "linux-appimage-starter/zstd-1.5.6.tar.gz", sha256: "30f35f71c1203369dc979ecde0400ffea93c27391bfd2ac5a9715d2173d92ff7", url: "https://github.com/facebook/zstd/archive/v1.5.6.tar.gz" },
  { to: "linux-appimage-starter/mimalloc-2.1.7.tar.gz", sha256: "0eed39319f139afde8515010ff59baf24de9e47ea316a315398e8027d198202d", url: "https://github.com/microsoft/mimalloc/archive/v2.1.7/mimalloc-2.1.7.tar.gz" },
  // How Alpine 3.21 built those four on the day the starter was made, with its patches.
  { to: "linux-appimage-starter/alpine-3.21-recipes.tar", sha256: "9e4eedada9150981d60da8b420314d806644a4a2a939c763af09718a1dd7a888", repo: "https://github.com/alpinelinux/aports", commit: "590fd1489813473277cf110fd88b1c3888d19367", paths: ["main/musl", "main/zlib", "main/zstd", "community/mimalloc2"] },
  { to: "windows-installer/StdUtils.2018-10-27.sources.tbz2", sha256: "c5e3b1a66219bc9564c2ccc1702691327eecf044ad33404ac268d725d22dca49", url: "https://github.com/lordmulder/stdutils/releases/download/1.14/StdUtils.2018-10-27.sources.tbz2" },
  { to: "windows-installer/Nsis7z_19.00.7z", sha256: "6f2f3730049926f40442ee0c8b7d3e3dee7ace544d82467ff8059ea3f4201c58", url: "https://nsis.sourceforge.io/mediawiki/images/6/69/Nsis7z_19.00.7z" },
  { to: "windows-installer/7z1900-src.7z", sha256: "9ba70a5e8485cf9061b30a2a84fe741de5aeb8dd271aab8889da0e9b3bf1868e", url: "https://www.7-zip.org/a/7z1900-src.7z" },
  // The commit in the DEPS file of Chromium 152.0.7977.167, which Electron 44.9.0's own DEPS names.
  { to: "electron-ffmpeg/ffmpeg-2b68d2ba.tar", sha256: "f01a25a536f2337081f219d5fcf959bbfbc9dacb5dc334db4a33b0561caab827", repo: "https://chromium.googlesource.com/chromium/third_party/ffmpeg", commit: "2b68d2babae73714846961fb0ee47e3b3d2e39a9", paths: ["."] },
  { to: "electron-ffmpeg/electron-44.9.0-patch-and-settings.tar", sha256: "bd9f252fe63d542a2ef4be7ffcd9682979b1e65f4cadac730055416b2e7993a7", repo: "https://github.com/electron/electron", commit: "fd148b9908b83c8dc09924e45e6df44b83b6bfe7", paths: ["LICENSE", "DEPS", "build/args", "patches/ffmpeg"] },
];

/** The AppImage begins with its starter: the file runtime-x86_64 of type2-runtime's release 20251108. */
const STARTER = { bytes: 944_632, sha256: "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d" };
/** Every plugin in the Windows installer's own layer, as its author offers it. */
const PLUGINS = {
  "StdUtils.dll": "b72e9013a6204e9f01076dc38dabbf30870d44dfc66962adbf73619d4331601e",
  "nsis7z.dll": "b393f05e8ff919ef071181050e1873c9a776e1a0ae8329aefff7007d0cadf592",
  "SpiderBanner.dll": "996a259e53ca18b89ec36d038c40148957c978c0fd600a268497d4c92f882a93",
  "WinShell.dll": "9be85b986ea66a6997dde658abe82b3147ed2a1a3dcb784bb5176f41d22815a6",
  "System.dll": "3eb38ae99653a7dbc724132ee240f6e5c4af4bfe7c01d31d23faf373f9f2eaca",
  "nsExec.dll": "5d9ceb1ce5f35aea5f9e5a0c0edeeec04dfefe0c77890c80c70e98209b58b962",
};

const ROOT = resolve(import.meta.dirname, "../.."), pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const stop = (message) => { console.error(`sources: ${message}`); process.exit(1); };
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const run = (cmd, ...args) => execFileSync(cmd, args, { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });
const temp = () => mkdtempSync(join(tmpdir(), "toolstat-sources-"));

function fetched({ url, repo, commit, paths }, dir) {
  if (url) return run("curl", "-sSfL", "--retry", "5", "--retry-all-errors", "--max-time", "300", url);
  const at = join(dir, commit), git = (...args) => run("git", "-C", at, ...args);
  run("git", "init", "-q", at);
  git("remote", "add", "origin", repo);
  // Of the big repositories only the files asked for; of ffmpeg everything.
  if (!paths.includes(".")) git("config", "remote.origin.promisor", "true");
  git("fetch", "-q", "--depth", "1", ...(paths.includes(".") ? [] : ["--filter=blob:none"]), "origin", commit);
  return git("-c", "core.autocrlf=false", "archive", "--format=tar", commit, ...paths);
}

function pack(folder) {
  if (pkg.devDependencies.electron !== ELECTRON) stop(`the sources here are those of Electron ${ELECTRON}, and package.json has ${pkg.devDependencies.electron}`);
  const dir = temp(), name = sourcesFile(pkg.version).replace(/\.tar\.gz$/, ""), wrong = [];
  try {
    for (const s of SOURCES) {
      const data = fetched(s, dir), sum = sha256(data), to = join(dir, name, s.to);
      console.log(`${sum}  ${s.to}  (${data.length} bytes)`);
      if (sum !== s.sha256) wrong.push(s.to);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, data);
    }
    if (wrong.length) stop(`not the pinned file: ${wrong.join(", ")}`);
    copyFileSync(join(import.meta.dirname, "sources-readme.md"), join(dir, name, "README.md"));
    writeFileSync(join(dir, name, "SOURCES.txt"), SOURCES.map((s) => `${s.sha256}  ${s.to}\n    ${s.url ?? `${s.repo} at ${s.commit}: ${s.paths.join(" ")}`}\n`).join(""));
    mkdirSync(folder, { recursive: true });
    run("tar", "-C", dir, "-czf", join(resolve(folder), sourcesFile(pkg.version)), name);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function check(folder) {
  const missing = releaseFiles(pkg.version).filter((f) => !readdirSync(folder).includes(f));
  if (missing.length) stop(`the release lacks ${missing.join(", ")}`);
  const starter = Buffer.alloc(STARTER.bytes), image = openSync(join(folder, updateFile("appimage", pkg.version)), "r");
  readSync(image, starter, 0, STARTER.bytes, 0);
  closeSync(image);
  if (sha256(starter) !== STARTER.sha256) stop("the AppImage begins with another starter than the one whose source is packed");
  const dir = temp();
  try {
    run("7z", "x", "-y", "-tNsis", `-o${dir}`, join(folder, updateFile("windows", pkg.version)), "-x!*.7z");
    const found = Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => /\.dll$/i.test(f.name)).map((f) => [f.name, sha256(readFileSync(join(f.parentPath, f.name)))]));
    const other = [...new Set([...Object.keys(PLUGINS), ...Object.keys(found)])].filter((f) => found[f] !== PLUGINS[f]);
    if (other.length) stop(`the Windows installer's plugins are not those named here: ${other.map((f) => `${f} ${found[f] ?? "is not in it"}`).join(", ")}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  console.log(`the starter, ${Object.keys(PLUGINS).length} plugins and all ${releaseFiles(pkg.version).length} files are the right ones`);
}

const [command, folder] = process.argv.slice(2);
if (command === "pack" && folder) pack(folder);
else if (command === "check" && folder) check(folder);
else { console.error("usage: sources.mjs pack <folder> | check <folder>"); process.exitCode = 2; }
