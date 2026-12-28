import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Every test makes its folders inside one, which goes when the run ends. */
export default function setup() {
  const dir = mkdtempSync(join(tmpdir(), "toolstat-tests-"));
  for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = dir;
  return () => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a program a test started still holds a file */ } };
}
