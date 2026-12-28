// What cost charts say about responses they cannot price: a gap or a count, never a drop to $0.
import { describe, expect, it } from "vitest";
import type { Totals } from "../src/shared/dashdata";
import { gapLine, niceTicks, sparkBars } from "../src/renderer/src/dash/labels";
import { costComparable, noteText } from "../src/renderer/src/dash/unpriced";

const T = (cost: number, unpriced: number, responses: number): Totals => ({ tokens: 0, output: 0, cacheRead: 0, cost, unpriced, responses });
const pt = (b: number, v: number): [number, number] => [b * 10, 100 - v];

describe("unpriced in cost charts", () => {
  it("a mixed series leaves a gap where nothing is priced; a measured zero still drops to zero", () => {
    expect(gapLine([5, null, 5], pt)).toBe("M0.0 95.0 M20.0 95.0");
  });

  it("a small trend hatches a bucket with nothing priced and draws nothing for a zero", () => {
    expect(sparkBars([5, null, 0, 10], 40, 22)).toEqual([
      { x: 0, w: 8.5, h: 10, unpriced: false }, { x: 10, w: 8.5, h: 6, unpriced: true }, { x: 30, w: 8.5, h: 20, unpriced: false }]);
  });

  it("axis steps are round, start at zero and reach the tallest bar", () => {
    expect(niceTicks(5.3e6, 3)).toEqual([0, 2e6, 4e6, 6e6]);
    for (const max of [0.004, 1, 17, 99, 100, 101, 4.2e8]) for (const want of [0, 1, 2, 4, 9]) {
      const t = niceTicks(max, want);
      expect([t[0], t.at(-1)! >= max * 0.999, t.length <= 5], `${max} in ${want}`).toEqual([0, true, true]);
    }
    expect(niceTicks(0, 3), "nothing recorded still draws a scale").toEqual([0, 1]);
  });

  it("the note names the models, or gives counts only when names are hidden", () => {
    const models = [{ model: "muse-a", responses: 3 }, { model: "muse-b", responses: 1 }];
    const name = (_g: string, k: string) => k.toUpperCase();
    expect(noteText(models, name, false)).toBe("4 unpriced responses not included: MUSE-A 3, MUSE-B 1");
    expect(noteText(models, name, true)).toBe("4 unpriced responses not included, from 2 models");
  });

  it("no cost change badge beside a period with nothing priced; an empty previous period is still New", () => {
    expect(costComparable(T(5, 0, 2), T(0, 3, 3))).toBe(false);
    expect(costComparable(T(0, 2, 2), T(1, 0, 1))).toBe(false);
    expect(costComparable(T(5, 0, 2), T(0, 0, 0))).toBe(true);
    expect(costComparable(T(5, 1, 3), T(1, 1, 3)), "the same part of both is priced").toBe(true);
    expect(costComparable(T(5, 0, 2), T(1, 2, 3)), "most of the period before is not").toBe(false);
  });
});
