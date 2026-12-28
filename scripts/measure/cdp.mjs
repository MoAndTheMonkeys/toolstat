/** Chromium switches that keep a covered window's page visible and painting, so timings and input do not stall. */
export const PAINT_WHEN_COVERED = ["--disable-features=CalculateNativeWinOcclusion", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
export const paintsWithin = (ms) => `new Promise((ok) => { requestAnimationFrame(() => ok(true)); setTimeout(() => ok(false), ${ms}); })`;
