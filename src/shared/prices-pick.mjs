// Select and convert LiteLLM price entries. Plain JS so the bundling script and the app share it.
const n = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

const BARE = { anthropic: true, openai: true };
const PREFIXED = new Set(["xai", "moonshot"]);

/**
 * The higher prices a vendor charges once a request's prompt passes a size, such as OpenAI above 272K tokens and
 * xAI above 200K: input_cost_per_token_above_<N>k_tokens and its siblings, without a service-tier suffix.
 */
// xAI's pricing table starts the tier at the size, its model pages above it: `atSizeUnknown` marks that conflict.
function longContext(v) {
  const at = Object.keys(v).map((k) => /^input_cost_per_token_above_(\d+)k_tokens$/.exec(k)?.[1]).find(Boolean);
  if (!at) return {};
  const tier = (k) => n(v[`${k}_above_${at}k_tokens`]);
  return { above: { at: Number(at) * 1000, input: tier("input_cost_per_token"), output: tier("output_cost_per_token"), cacheRead: tier("cache_read_input_token_cost"), cacheWrite: tier("cache_creation_input_token_cost"), cacheWrite1h: tier("cache_creation_input_token_cost_above_1hr"), ...(v.litellm_provider === "xai" ? { atSizeUnknown: true } : {}) } };
}

/** Raise when pickPrices keeps or converts entries differently: a list saved by an older picker is then set aside. */
export const PICK_VERSION = 2;

/** @returns {Record<string, {input:number|null,output:number|null,cacheRead:number|null,cacheWrite:number|null,cacheWrite1h:number|null}>} */
export function pickPrices(raw) {
  const out = {}, from = {};
  for (const [name, v] of Object.entries(raw ?? {})) {
    if (!v || typeof v !== "object") continue;
    // Each vendor's own entry: Anthropic and OpenAI list bare names, xAI and Moonshot prefix theirs.
    const direct = BARE[v.litellm_provider] ? !name.includes("/") : name.startsWith(`${v.litellm_provider}/`) && PREFIXED.has(v.litellm_provider);
    if (!direct) continue;
    const model = name.slice(name.indexOf("/") + 1);
    if (v.mode && v.mode !== "chat" && v.mode !== "responses") continue;
    const input = n(v.input_cost_per_token);
    const output = n(v.output_cost_per_token);
    if (input == null && output == null) continue;
    // An Anthropic or OpenAI name wins over the same name from xAI or Moonshot, whatever order the list has.
    if (out[model] && (!BARE[v.litellm_provider] || from[model])) continue;
    from[model] = !!BARE[v.litellm_provider];
    out[model] = {
      input,
      output,
      cacheRead: n(v.cache_read_input_token_cost),
      cacheWrite: n(v.cache_creation_input_token_cost),
      cacheWrite1h: n(v.cache_creation_input_token_cost_above_1hr),
      ...longContext(v),
    };
  }
  return out;
}
