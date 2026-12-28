import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compareVersions, TOOL_IDS, TOOLS } from "../src/shared/tool-table";

const SRC = resolve(__dirname, "../src");
const files = (readdirSync(SRC, { recursive: true, encoding: "utf8" })).filter((f) => /\.tsx?$/.test(f)).map((f) => join(SRC, f));
/** What a tool needs beside its row: its history reader, its limits reader and its hub route. */
const READERS = /^(main\/history\/|main\/discover\.ts|main\/limits\/read\.ts|main\/limits\/hub\.ts|shared\/tool-table\.ts)/;
/** The stand-in paths of a test drive. */
const NOT_LISTS = new Set(["main/index.ts"]);

describe("the tool table", () => {
  it("is the only list of tools: no other line names two of them", () => {
    const id = `(?:${TOOL_IDS.join("|")})`, named = new RegExp(`["'\`](${id})["'\`]|\\b(${id}): |import (${id}) from`, "g");
    const lists = files.filter((f) => !READERS.test(relative(SRC, f).replaceAll("\\", "/")) && !NOT_LISTS.has(relative(SRC, f).replaceAll("\\", "/"))).flatMap((f) =>
      readFileSync(f, "utf8").split("\n").flatMap((line, i) => (new Set([...line.matchAll(named)].map((m) => m[1] ?? m[2] ?? m[3])).size > 1 ? [`${relative(SRC, f)}:${i + 1}`] : [])));
    expect(lists).toEqual([]);
  });

  it.each(TOOL_IDS)("%s has a logo, a colour, an https install page, and its own arguments to sign in when it has limits", (t) => {
    const x = TOOLS[t];
    expect(existsSync(join(SRC, `renderer/src/logos/${t}.svg`))).toBe(true);
    expect(x.color).toMatch(/^#[0-9A-F]{6}$/i);
    expect(x.install).toMatch(/^https:\/\//);
    if (x.limits) expect([x.login, x.update ?? x.updates]).toEqual([expect.stringMatching(/^[a-z ]+$/), expect.any(String)]);
  });

  it("compares versions by number", () => {
    expect(["1.4.9", "1.4.13", "1.10.0", "1.4.2"].sort(compareVersions)).toEqual(["1.4.2", "1.4.9", "1.4.13", "1.10.0"]);
    expect(compareVersions("2.1.304", "2.1.304")).toBe(0);
  });
});
