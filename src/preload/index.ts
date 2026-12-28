import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { ToolstatApi, WirePatch } from "@shared/types";

const api: ToolstatApi = {
  getSnapshot: async () => {
    const snapshot = await ipcRenderer.invoke("app:snapshot");
    // Two frames on, the page has drawn it, and the main process may start its first read of the history.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => ipcRenderer.send("app:shown"))));
    return snapshot;
  },
  refreshLimits: (tool) => ipcRenderer.invoke("app:refreshLimits", tool),
  rescan: () => ipcRenderer.invoke("app:rescan"),
  setSettings: (patch) => ipcRenderer.invoke("app:setSettings", patch),
  saveDashboards: (d) => ipcRenderer.invoke("app:saveDashboards", d),
  setFullScreen: (on) => ipcRenderer.invoke("app:fullScreen", on),
  projectIcons: (paths) => ipcRenderer.invoke("app:projectIcons", paths),
  openLogs: () => ipcRenderer.invoke("app:openLogs"),
  copyDiagnostics: () => ipcRenderer.invoke("app:diagnostics"),
  log: (level, event, data) => ipcRenderer.send("app:log", level, event, data),
  pickFolder: () => ipcRenderer.invoke("app:pickFolder"),
  cancelDiscover: () => ipcRenderer.send("app:discoverCancel"),
  onDiscoverProgress: (cb) => {
    const h = (_e: IpcRendererEvent, p: { folders: number; found: number }) => cb(p);
    ipcRenderer.on("app:discoverProgress", h);
    return () => ipcRenderer.removeListener("app:discoverProgress", h);
  },
  signIn: (source) => ipcRenderer.invoke("app:signIn", source),
  saveHub: (url, key, requestId) => ipcRenderer.invoke("app:hub:save", url, key, requestId),
  cancelHub: (requestId) => ipcRenderer.invoke("app:hub:cancel", requestId),
  removeHub: () => ipcRenderer.invoke("app:hub:remove"),
  checkUpdate: () => ipcRenderer.invoke("app:update:check"),
  installUpdate: () => ipcRenderer.invoke("app:update:install"),
  onUpdate: (cb) => {
    const h = (_e: IpcRendererEvent, patch: WirePatch) => cb(patch);
    ipcRenderer.on("app:update", h);
    return () => ipcRenderer.removeListener("app:update", h);
  },
};

contextBridge.exposeInMainWorld("toolstat", api);
