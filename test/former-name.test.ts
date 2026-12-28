import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { dataName, removeFormerAutostart } from "../src/main/former-name";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("a computer that had Usageboard keeps its data folder; a new one gets Toolstat's", () => {
  dir = mkdtempSync(join(tmpdir(), "toolstat-former-"));
  expect(dataName(dir)).toBe("Toolstat");
  mkdirSync(join(dir, "Usageboard"));
  expect(dataName(dir), "a folder with no settings is not an install").toBe("Toolstat");
  writeFileSync(join(dir, "Usageboard", "settings.json"), "{}");
  expect(dataName(dir)).toBe("Usageboard");
});

it("removes the old start entry, and does nothing without one", () => {
  dir = mkdtempSync(join(tmpdir(), "toolstat-former-"));
  const file = join(dir, "usageboard.desktop");
  writeFileSync(file, "");
  removeFormerAutostart(file);
  expect(existsSync(file)).toBe(false);
  removeFormerAutostart(file);
});
