import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@shared": resolve(import.meta.dirname, "src/shared") } },
  test: { include: ["test/**/*.test.ts"], environment: "node", globalSetup: "test/temp-folder.ts", testTimeout: 20_000, hookTimeout: 20_000 }, // many tests start real processes, slow on a busy computer
});
