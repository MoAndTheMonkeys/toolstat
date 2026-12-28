/**
 * Calls `quit` once every piece of closing work has settled, always from a later task. Work that is already done
 * settles inside Electron's before-quit dispatch; app.quit() there runs nested in Electron's first quit, whose
 * outer call then clears its quitting flag, so on a Mac the window closes and the app never exits.
 */
export function quitWhenSettled(work: Promise<unknown>[], quit: () => void): Promise<void> {
  return Promise.allSettled(work).then(() => new Promise<void>((resolve) => setImmediate(() => { quit(); resolve(); })));
}
