import { contextBridge, ipcRenderer } from "electron";

const MEMORY_RELEASE_CHANNEL = "batten:release-memory";
const REQUEST_MEMORY_RELEASE_CHANNEL = "batten:request-memory-release";

contextBridge.exposeInMainWorld("battenDesktop", {
  isDesktop: true,
  platform: process.platform,
  onMemoryRelease(callback: () => void): () => void {
    const listener = (): void => {
      callback();
    };
    ipcRenderer.on(MEMORY_RELEASE_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(MEMORY_RELEASE_CHANNEL, listener);
    };
  },
  requestMemoryRelease(): Promise<void> {
    return ipcRenderer.invoke(REQUEST_MEMORY_RELEASE_CHANNEL) as Promise<void>;
  },
});
