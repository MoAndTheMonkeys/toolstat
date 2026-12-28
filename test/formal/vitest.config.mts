// The formal checks: bounded exhaustive runs, kept out of `pnpm test` (see .claude/skills/verify-history-reader).
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@shared": resolve(import.meta.dirname, "../../src/shared") } },
  test: { include: ["test/formal/**/*.check.ts"], environment: "node", root: resolve(import.meta.dirname, "../..") },
});
