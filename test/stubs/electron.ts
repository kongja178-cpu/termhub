// Minimal stand-in for the electron module so main-process modules can be imported under plain Node.
const noop = () => undefined;
export const ipcMain = { on: noop, handle: noop, removeHandler: noop };
export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (s: string) => Buffer.from(s),
  decryptString: (b: Buffer) => b.toString(),
};
export class BrowserWindow {}
export const app = { getPath: () => '', isPackaged: false, getAppPath: () => '' };
