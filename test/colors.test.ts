import { describe, expect, it } from "vitest";
import { TOOL_IDS } from "../src/shared/types";
import { APART, difference, familyColor, familyOf, forTheme, lineShade, modelShades, projectColor, shade, type Family } from "../src/shared/colors";

const names = (family: Family, ...models: string[]) => models.map((m): [string, Family] => [m, family]);
const CLAUDE = names("claude", "claude-opus-4-1", "claude-sonnet-4-5", "claude-opus-4-7", "claude-haiku-4-5", "claude-opus-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1");
const CODEX = names("codex", "gpt-5.3-codex", "gpt-5.4", "gpt-5.5", "gpt-6-sol", "gpt-6-astra", "gpt-6-luna", "gpt-6.1-sol");
const MUSE = names("muse", "muse-spark-1.3", "muse-wonder-full-1.0", "muse-spark-2.0", "muse-wonder-1.0");
const closest = (shades: Map<string, string>) => { const c = [...shades.values()]; return Math.min(...c.flatMap((a, i) => c.slice(i + 1).map((b) => difference(a, b)))); };
const hueOf = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), max = Math.max(r, g, b), d = max - Math.min(r, g, b); return (60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4)) % 360; };

describe("fixed colours", () => {
  it("gives a line's first model the fixed shade", () => {
    for (const [model, family, hex] of [["claude-fable-5-1", "claude", "#C2410C"], ["claude-opus-5-5", "claude", "#EA7A3B"], ["claude-haiku-5-5", "claude", "#F9C784"], ["gpt-6-astra", "codex", "#2F5BD8"], ["gpt-6.1-sol", "codex", "#6FA8FF"], ["muse-wonder-full-1.0", "muse", "#12B886"], ["muse-wonder-1.0", "muse", "#51CF9E"]] as const)
      expect(modelShades([[model, family]], {}, "dark").get(model), model).toBe(hex);
    expect(familyOf("anything", "codex")).toBe("codex");
    expect(projectColor("/x/y")).toBe(projectColor("/x/y"));
  });

  it.each([["Claude", CLAUDE], ["Codex", CODEX], ["Muse", MUSE]] as const)("keeps every %s version tellable apart, in the provider's hue, in both themes", (_, models) => {
    for (const theme of ["dark", "light"] as const) {
      const shades = modelShades(models, {}, theme), hue = hueOf(familyColor(models[0][1]));
      expect(shades.size).toBe(models.length);
      expect(closest(shades), `${theme} ${[...shades].join(" ")}`).toBeGreaterThanOrEqual(APART - 1);
      for (const [m, c] of shades) expect(Math.abs(((hueOf(c) - hue + 540) % 360) - 180), `${theme} ${m} ${c}`).toBeLessThan(35);
    }
  });

  it("never moves a model's shade when a new model appears", () => {
    for (const all of [CLAUDE, CODEX, MUSE]) for (let n = 1; n < all.length; n++) {
      const before = modelShades(all.slice(0, n), {}, "dark"), after = modelShades(all.slice(0, n + 1), {}, "dark");
      for (const [m, c] of before) expect(after.get(m), m).toBe(c);
    }
  });

  // What OpenCode, Pi, Hermes and Antigravity run: makers whose models have no colour of their own.
  const OPEN = names("unknown", "deepseek-v4", "glm-5.1", "qwen3.5-coder", "minimax-m3", "gemini-3.1-pro", "mistral-large-3", "llama-5-maverick", "nemotron-4");
  it.each(["dark", "light"] as const)("gives eight models of unknown makers eight colours to tell apart, none of them the grey of Other (%s)", (theme) => {
    const shades = modelShades(OPEN, {}, theme), other = theme === "dark" ? "#596075" : "#a4aab9"; // --s7 in styles.css
    expect(closest(shades), [...shades].join(" ")).toBeGreaterThanOrEqual(6);
    for (const [m, c] of shades) expect(difference(c, other), `${m} ${c}`).toBeGreaterThanOrEqual(6);
  });
  it.each([["claude", "claude-opus-4-"], ["codex", "gpt-5."], ["grok", "grok-4."], ["unknown", "vendor-"]] as const)("never gives two of 60 %s models one colour", (family, stem) => {
    for (const theme of ["dark", "light"] as const) {
      const shades = modelShades(names(family, ...Array.from({ length: 60 }, (_, i) => `${stem}${i}`)), {}, theme);
      expect(closest(shades), theme).toBeGreaterThan(2);
    }
  });

  it("knows a maker's model by its maker's name before a line another maker also uses", () => {
    expect(["gpt-5.3-codex-spark", "muse-spark-1.3", "claude-opus-5-5", "sonnet"].map((m) => familyOf(m))).toEqual(["codex", "muse", "claude", "claude"]);
  });

  it("applies overrides: a provider recolours its models, a model override wins", () => {
    const o = { "family:claude": "#ff0000" };
    expect(familyColor("claude", o)).toBe("#ff0000");
    expect(lineShade("claude-opus-5-5", "claude", o)).toBe("#ff0000"); // Opus is the base step
    expect(lineShade("claude-fable-5-1", "claude", o)).toBe(shade("#ff0000", -0.3));
    expect(modelShades(names("claude", "claude-opus-4-7", "claude-opus-5-5"), { ...o, "model:claude-opus-5-5": "#00ff00" }, "dark").get("claude-opus-5-5")).toBe("#00ff00");
    const line = names("claude", "claude-opus-5", "claude-opus-5-1", "claude-opus-5-2"), plain = modelShades(line, {}, "dark"), own = modelShades(line, { "model:claude-opus-5": "#00ff00" }, "dark");
    expect([...own].slice(1), "recolouring one model moves no other").toEqual([...plain].slice(1));
    expect(closest(modelShades(names("claude", "claude-opus-4-7", "claude-opus-5-5"), o, "dark"))).toBeGreaterThanOrEqual(APART);
  });

  it("darkens pale shades on a light background only", () => {
    expect(forTheme("#F9C784", "dark")).toBe("#F9C784");
    expect(forTheme("#F9C784", "light")).not.toBe("#F9C784");
    expect(forTheme("#2F5BD8", "light")).toBe("#2F5BD8");
  });
});

it("gives every tool a colour of its own", () => {
  const near = TOOL_IDS.flatMap((a, i) => TOOL_IDS.slice(i + 1).map((b) => [a, b, difference(familyColor(a), familyColor(b))] as const)).filter(([, , d]) => d < APART - 0.2);
  expect(near).toEqual([]);
});

it("does not take a maker from letters inside another model's name", () => {
  for (const model of ["qwen-turbo2", "solar-pro-3"]) expect(familyOf(model), model).toBe("unknown");
  for (const model of ["gpt-6-sol", "o3-mini", "openai/o4"]) expect(familyOf(model), model).toBe("codex");
});
