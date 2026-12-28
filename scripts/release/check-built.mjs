#!/usr/bin/env node
// Reads a built app back: Electron's fuses that Toolstat closes are closed, and a Mac app asks for no camera, microphone or Bluetooth.
//   node scripts/release/check-built.mjs dist/linux-unpacked | dist/win-unpacked | <folder>/Toolstat.app
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const app = process.argv[2] ?? "", stop = (message) => { console.error(`check-built: ${message}`); process.exit(1); };
const plist = join(app, "Contents", "Info.plist"), mac = existsSync(plist);
const binary = (mac ? ["Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework"] : ["Toolstat.exe", "toolstat"]).map((f) => join(app, f)).find(existsSync);
if (!binary) stop(`no Toolstat in "${app}"`);

// The fuse wire (electron/fuses): this mark, a version byte, a length byte, then "0", "1" or "r" (removed) for each fuse. A universal Mac binary holds one per processor.
const MARK = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"), CLOSED = { runAsNode: 0, enableNodeOptionsEnvironmentVariable: 2, enableNodeCliInspectArguments: 3 };
const data = readFileSync(binary), open = [];
let wires = 0;
for (let at = data.indexOf(MARK); at >= 0; at = data.indexOf(MARK, at + 1), wires++) {
  const wire = data.toString("latin1", at + MARK.length + 2, at + MARK.length + 2 + data[at + MARK.length + 1]);
  for (const [name, i] of Object.entries(CLOSED)) if (!"0r".includes(wire[i] ?? "?")) open.push(name);
}
if (wires !== (mac ? 2 : 1)) stop(`${wires} fuse wires in ${binary}`);
if (open.length) stop(`open fuses: ${[...new Set(open)].join(", ")}`);
const asks = mac ? readFileSync(plist, "utf8").match(/NS(?:AudioCapture|Bluetooth\w*|Camera|Microphone)UsageDescription/g) : null;
if (asks) stop(`Info.plist has ${asks.join(", ")}`);
console.log(`${Object.keys(CLOSED).length} fuses closed${mac ? " for both processors, and no unused permission text" : ""}: ${app}`);
