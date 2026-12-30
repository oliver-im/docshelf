/** Desktop host APIs used by this desktop-only plugin; never exposed to report guests. */
declare module 'electron' {
  export const shell: {
    showItemInFolder(path: string): void;
    trashItem(path: string): Promise<void>;
    openExternal(url: string): Promise<void>;
  };
  export const webFrame: {
    getZoomFactor(): number;
  };
}

declare module '@electron/remote' {
  export const dialog: {
    showMessageBox(options: { type: string; title: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }): Promise<{ response: number }>;
    showSaveDialog(options: { title: string; buttonLabel: string; defaultPath: string; filters: { name: string; extensions: string[] }[] }): Promise<{ canceled: boolean; filePath?: string }>;
    showOpenDialog(options: { title: string; buttonLabel: string; properties: string[]; defaultPath: string }): Promise<{ canceled: boolean; filePaths: string[] }>;
  };
  export const webContents: {
    fromId(id: number): {
      /** Obsidian's main process shows its own menu for right-clicks in webviews unless this is set. */
      noContextMenu: boolean;
      sendInputEvent(event: { type: 'mouseUp'; x: number; y: number; button: 'left'; clickCount: number }): void;
      getZoomFactor(): number;
      executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[]): Promise<unknown>;
      insertCSS(css: string): Promise<string>;
      removeInsertedCSS(key: string): Promise<void>;
    } | undefined;
  };
  export const session: {
    fromPartition(partition: string): {
      webRequest: {
        onBeforeRequest(filter: { urls: string[] }, listener: ((details: { url: string; resourceType: string }, callback: (response: { cancel?: boolean }) => void) => void) | null): void;
      };
    };
  };
}
