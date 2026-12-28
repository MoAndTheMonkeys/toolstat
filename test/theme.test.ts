import { describe, expect, it } from "vitest";
import { resolveTheme } from "../src/shared/types";

describe("theme", () => {
  it("an explicit choice wins over the desktop scheme; System follows it", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});
