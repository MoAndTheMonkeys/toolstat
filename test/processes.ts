import { expect, vi } from "vitest";

export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A Mac lists a killed process until the system has cleared it, up to a second later when busy. */
export const allGone = (pids: number[]) => vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 3000, interval: 20 });
