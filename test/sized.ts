// No layout under Node: a chart's measured box starts at a drawable size, so its SVG renders.
// In a test file: vi.mock("react", async (real) => (await import("./sized")).sized(await real()));
export const box = { w: 444, h: 226 };
export function sized(React: typeof import("react")) {
  const useState = ((init: unknown) => React.useState(init && typeof init === "object" && "w" in init && "h" in init && (init as { w: number }).w === 0 ? { ...box } : init)) as typeof React.useState;
  return { ...React, default: { ...React, useState }, useState };
}
