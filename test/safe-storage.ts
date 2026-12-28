import type { SafeStorageLike } from "../src/main/accounts/keystore";

const plain = (b: Buffer) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString();
/** Stands in for the computer's keyring: what it stores can't be read by eye, and nothing more. */
export const fakeSafeStorage = (backend = "gnome_libsecret", available = true): SafeStorageLike => ({
  isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => backend,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decryptString: plain,
  decryptStringAsync: async (b) => ({ result: plain(b) }),
});
