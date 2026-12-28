import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { mount } from "./dom";

const log = vi.fn();
(globalThis as any).window.toolstat = { log };
const { Guard } = await import("../src/renderer/src/Guard");

it("says that a page couldn't be shown, and notes why, instead of leaving the window empty", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const { el, render, unmount } = mount();
  await render(createElement("div", null, createElement("nav", null, "Pages"), createElement(Guard, null, createElement(() => { throw new Error("bad chart"); }))));
  expect(el.textContent).toContain("Pages");
  expect(el.textContent).toContain("This page couldn't be shown");
  expect(log).toHaveBeenCalledWith("error", "page-failed", { message: expect.stringContaining("bad chart") });
  await unmount();
  quiet.mockRestore();
});
