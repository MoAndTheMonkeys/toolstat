// What a Toolstat release holds, shared by the app's updater and scripts/release/sign.mjs: the files, their list of
// sums, and the release key that signs the list. It imports only Node, so Node can run it as it is.
import { createPublicKey, verify } from "node:crypto";

export const REPO = "MoAndTheMonkeys/toolstat";
export const SUMS = "SHA256SUMS.txt", SIGNATURE = "SHA256SUMS.txt.sig";
/** The public half of the Ed25519 release key. Its secret half is never on GitHub. */
export const RELEASE_KEY = "03d255734445d83359f66106214e17a1f9367813a4ec44ff1f73428734fb43e7";

/** How a copy was installed, which decides the file it updates from. */
export type InstallKind = "windows" | "mac" | "deb" | "appimage";
/** Each file carries its version in its name, so a signed list of an older release never passes for a newer one. */
export const updateFile = (kind: InstallKind, version: string): string =>
  ({ windows: `Toolstat-Setup-${version}-x64.exe`, mac: `Toolstat-${version}-universal.zip`, deb: `toolstat_${version}_amd64.deb`, appimage: `Toolstat-${version}-x86_64.AppImage` })[kind];
/** The source of the LGPL parts in the installers (scripts/release/sources.mjs). */
export const sourcesFile = (version: string): string => `Toolstat-${version}-lgpl-sources.tar.gz`;
/** Every file a release must hold; the dmg is for a first install by hand. */
export const releaseFiles = (version: string): string[] =>
  [...(["windows", "mac", "deb", "appimage"] as const).map((k) => updateFile(k, version)), `Toolstat-${version}-universal.dmg`, sourcesFile(version)];

/** The list's sums by file name; null when a line is not `<sha256>  <name>`. */
export function parseSums(text: string): Map<string, string> | null {
  const sums = new Map<string, string>();
  for (const line of text.split("\n").filter(Boolean)) {
    const m = /^([0-9a-f]{64}) [ *]([\w.-]+)$/.exec(line);
    if (!m || sums.has(m[2])) return null;
    sums.set(m[2], m[1]);
  }
  return sums.size ? sums : null;
}

/** The sums of a list that `key` signed; null for any other. The signature is 128 hex digits. */
export function signedSums(text: string, signature: string, key = RELEASE_KEY): Map<string, string> | null {
  const sig = signature.trim();
  if (!/^[0-9a-f]{128}$/.test(sig)) return null;
  // The fixed DER header of an Ed25519 public key (RFC 8410).
  const publicKey = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${key}`, "hex"), format: "der", type: "spki" });
  return verify(null, Buffer.from(text), publicKey, Buffer.from(sig, "hex")) ? parseSums(text) : null;
}
