#!/usr/bin/env node
// Signs a Toolstat release, so installed copies can update to it (src/main/release.ts, src/main/update.ts).
//
//   node scripts/release/sign.mjs release v0.6.0 --commit <full SHA>   check the draft on GitHub, sign it, attach the signature
//   node scripts/release/sign.mjs sign <SHA256SUMS.txt>                write <file>.sig beside it
//   node scripts/release/sign.mjs verify <SHA256SUMS.txt>              check <file>.sig beside it
//   node scripts/release/sign.mjs keygen                               a new key: the secret on stdout, its public half on stderr
//
// The secret half of the key is read from TOOLSTAT_SIGNING_KEY (64 hex digits) for one command and is never on GitHub:
// someone who took over the repository could then publish files, but no installed copy would accept them.
// `release` signs only what the release workflow built on GitHub's own machines from the reviewed commit, never what
// the draft says about itself.
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseSums, RELEASE_KEY, releaseFiles, REPO, SIGNATURE, signedSums, SUMS } from "../../src/main/release.ts";

const WORKFLOW = ".github/workflows/release.yml";
const stop = (message) => { console.error(`sign: ${message}; nothing was signed`); process.exit(1); };
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const api = (path) => JSON.parse(gh("api", `repos/${REPO}/${path}`));
// The fixed DER header of an Ed25519 private key (RFC 8410).
const privateKey = (hex) => createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${hex}`, "hex"), format: "der", type: "pkcs8" });

function signatureOf(sums) {
  const secret = (process.env.TOOLSTAT_SIGNING_KEY ?? "").trim();
  if (!/^[0-9a-f]{64}$/.test(secret)) stop("TOOLSTAT_SIGNING_KEY must hold the release key, 64 hex digits");
  const signature = `${sign(null, sums, privateKey(secret)).toString("hex")}\n`;
  if (!signedSums(sums.toString(), signature)) stop("this is not the key the app carries, or the list of sums is damaged");
  return signature;
}

function release(tag, commit) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "")) stop("name the release's tag, such as v0.6.0");
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) stop("--commit must name the reviewed commit by all 40 digits of its SHA");
  const draft = api("releases?per_page=100").find((r) => r.tag_name === tag);
  if (!draft?.draft) stop(draft ? `${tag} is already published` : `there is no draft ${tag}`);
  if (api(`commits/refs/tags/${tag}`).sha !== commit) stop(`${tag} is not at the commit you named`);
  if (!["ahead", "identical"].includes(api(`compare/${commit}...main`).status)) stop("that commit is not in main");
  const run = api(`actions/workflows/release.yml/runs?event=push&head_sha=${commit}&per_page=100`).workflow_runs
    .filter((r) => r.head_branch === tag && r.path === WORKFLOW && r.head_repository?.full_name === REPO && r.conclusion === "success").sort((a, b) => b.id - a.id)[0];
  if (!run) stop(`no release run of ${tag} at that commit has succeeded`);
  const elsewhere = api(`actions/runs/${run.id}/jobs?per_page=100`).jobs.filter((j) => j.conclusion !== "skipped" && j.runner_group_name !== "GitHub Actions");
  if (elsewhere.length) stop(`these jobs did not run on GitHub's own machines: ${elsewhere.map((j) => j.name).join(", ")}`);
  const dir = mkdtempSync(join(tmpdir(), "toolstat-sign-"));
  try {
    gh("run", "download", String(run.id), "--repo", REPO, "--name", "release", "--dir", dir);
    const sums = readFileSync(join(dir, SUMS)), listed = parseSums(sums.toString()), names = releaseFiles(tag.slice(1)).sort().join();
    const built = new Map(readdirSync(dir).filter((f) => f !== SUMS).map((f) => [f, sha256(readFileSync(join(dir, f)))]));
    const online = new Map(draft.assets.filter((a) => a.name !== SIGNATURE).map((a) => [a.name, a.digest?.replace("sha256:", "")]));
    if (!listed || [...listed.keys()].sort().join() !== names) stop(`${SUMS} does not list exactly the files a release holds`);
    if ([...built.keys()].sort().join() !== names || [...built].some(([f, s]) => listed.get(f) !== s)) stop(`the files the run built are not those in ${SUMS}`);
    if (online.size !== listed.size + 1 || online.get(SUMS) !== sha256(sums) || [...listed].some(([f, s]) => online.get(f) !== s)) stop("the draft's files are not those the run built");
    writeFileSync(join(dir, SIGNATURE), signatureOf(sums));
    gh("release", "upload", tag, join(dir, SIGNATURE), "--repo", REPO, "--clobber");
    console.log(`${tag}: signed the ${listed.size} files that ${run.html_url} built. Publish the draft when it is ready.`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const { positionals: [command, target], values } = parseArgs({ allowPositionals: true, options: { commit: { type: "string" } } });
if (command === "keygen") {
  const secret = randomBytes(32).toString("hex");
  console.log(secret);
  console.error(`public half, for RELEASE_KEY: ${createPublicKey(privateKey(secret)).export({ format: "der", type: "spki" }).subarray(-32).toString("hex")}`);
} else if (command === "sign" && target) {
  writeFileSync(`${target}.sig`, signatureOf(readFileSync(target)));
  console.log(`signed: ${target}.sig`);
} else if (command === "verify" && target) {
  const sums = signedSums(readFileSync(target, "utf8"), readFileSync(`${target}.sig`, "utf8"));
  console.log(sums ? `good: ${RELEASE_KEY.slice(0, 8)}… signed ${sums.size} files` : "not signed by the release key");
  process.exitCode = sums ? 0 : 1;
} else if (command === "release") release(target, values.commit);
else { console.error("usage: sign.mjs release <tag> --commit <SHA> | sign <file> | verify <file> | keygen"); process.exitCode = 2; }
