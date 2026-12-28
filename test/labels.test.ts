// Chart layout: flow labels never overlap, the first date is not cut, and no column leaves a hole.
import { describe, expect, it } from "vitest";
import { edgeAnchor, spread, tipPlace } from "../src/renderer/src/dash/labels";
import { fillDown } from "../src/renderer/src/dash/layout";

describe("chart labels", () => {
  it("spreads crowded labels apart in order and keeps them inside the chart", () => {
    const ys = spread([300, 301, 302, 303], 15, 310);
    for (let k = 1; k < ys.length; k++) expect(ys[k] - ys[k - 1]).toBeGreaterThanOrEqual(15);
    expect(ys[ys.length - 1]).toBeLessThanOrEqual(310 - 7.5);
    expect(spread([20, 100], 15, 300)).toEqual([20, 100]); // already apart: untouched
  });
  it("anchors edge ticks inward", () => {
    expect([edgeAnchor(6, 600), edgeAnchor(300, 600), edgeAnchor(594, 600)]).toEqual(["start", "middle", "end"]);
  });
});

describe("the hover box", () => {
  it("stays in the window wherever the pointer is, with nine lines and at its widest", () => {
    const [W, H, w, h] = [1280, 720, 280, 230];
    for (let x = 0; x <= W; x += 20) for (let y = 0; y <= H; y += 20) {
      const at = tipPlace(x, y, W, H), left = "left" in at ? at.left! : W - at.right! - w, top = "top" in at ? at.top! : H - at.bottom! - h;
      expect(left >= 0 && left + w <= W && top >= 0 && top + h <= H, `${x},${y}`).toBe(true);
      expect(x >= left && x <= left + w && y >= top && y <= top + h, `under the pointer at ${x},${y}`).toBe(false);
    }
  });
});

describe("fillDown", () => {
  it("stretches only a widget with nothing below it, to the last row", () => {
    const items = [
      { i: "a", x: 0, y: 0, w: 8, h: 5 }, { i: "lim", x: 8, y: 0, w: 4, h: 2 }, { i: "tab", x: 8, y: 2, w: 4, h: 2 },
    ];
    expect(fillDown(items, 5).map((it) => [it.i, it.h])).toEqual([["a", 5], ["lim", 2], ["tab", 3]]);
  });
});
