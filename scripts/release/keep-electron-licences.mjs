// electron-builder deletes Electron's and Chromium's licence texts from a Mac build (electronMac.js), so they go inside the app first.
import { copyFileSync } from "node:fs";
import { join } from "node:path";

export default function keepElectronLicences({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== "darwin") return;
  const to = join(appOutDir, "Electron.app", "Contents", "Resources");
  copyFileSync(join(appOutDir, "LICENSE"), join(to, "LICENSE.electron.txt"));
  copyFileSync(join(appOutDir, "LICENSES.chromium.html"), join(to, "LICENSES.chromium.html"));
}
