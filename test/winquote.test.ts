import { describe, expect, it } from "vitest";
import { winQuote } from "../src/main/tools";

// The C runtime's rule: backslashes are literal unless they precede a quote; 2n+1 backslashes before a quote give n and a quote.
describe("Windows argument quoting for .cmd shims", () => {
  it("leaves plain arguments alone and quotes the rest so the shim reads them back unchanged", () => {
    expect(winQuote("app-server")).toBe("app-server");
    expect(winQuote("--max-turns=1")).toBe("--max-turns=1");
    expect(winQuote("C:\\Users\\me\\claude.cmd")).toBe("C:\\Users\\me\\claude.cmd");
    expect(winQuote('{"disableAllHooks":true}')).toBe('"{\\"disableAllHooks\\":true}"');
    expect(winQuote("C:\\My Tools\\")).toBe('"C:\\My Tools\\\\"');
    expect(winQuote("")).toBe('""');
  });
});
