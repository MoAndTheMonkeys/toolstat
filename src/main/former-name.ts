// Toolstat was called Usageboard before its first public release. A computer that had it keeps its data folder and
// keyring entry under that name, so settings, history and a saved hub key carry over, and its old start entry goes.
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { autostartFile } from "./autostart";

const FORMER = "Usageboard";

/** The name of this install's data folder and keyring entry. */
export const dataName = (appData: string, exists = existsSync): string => (exists(join(appData, FORMER, "settings.json")) ? FORMER : "Toolstat");

/** Windows keeps start entries by name; the old one points at a program that is gone. */
export const FORMER_LOGIN_ITEM = `electron.app.${FORMER}`;
export const removeFormerAutostart = (file = join(dirname(autostartFile()), "usageboard.desktop")): void => rmSync(file, { force: true });

/** Where a Mac update goes: the same place, except that a copy still in Usageboard.app moves to Toolstat.app. */
export function macTarget(app: string, exists = existsSync): string {
  const named = join(dirname(app), "Toolstat.app");
  return app.endsWith(`/${FORMER}.app`) && !exists(named) ? named : app;
}
