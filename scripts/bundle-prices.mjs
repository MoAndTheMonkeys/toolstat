// Refresh the bundled fallback price list from LiteLLM's public file.
// Usage: node scripts/bundle-prices.mjs [path-to-downloaded-json]
// Keeps direct Anthropic and OpenAI entries (no provider prefix), the ones Claude Code and Codex record.
import { readFileSync, writeFileSync } from "node:fs";
import { PICK_VERSION, pickPrices } from "../src/shared/prices-pick.mjs";

const SOURCE = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const raw = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) : await (await fetch(SOURCE)).json();
const out = { fetchedAt: new Date().toISOString().slice(0, 10), source: SOURCE, pick: PICK_VERSION, models: pickPrices(raw) };
writeFileSync(new URL("../resources/prices-bundled.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`bundled ${Object.keys(out.models).length} models, dated ${out.fetchedAt}`);
