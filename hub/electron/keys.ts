import { safeStorage } from "electron";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { pathIn, save } from "@alrai/kit";
import { isApi, type ApiId } from "@alrai/ai/catalog";

function file(home: string, id: ApiId) {
  if (!isApi(id)) throw new Error("Choose an API provider.");
  return pathIn(home, "hub/keys/" + id + ".enc");
}

export async function requireEncryption() {
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
    throw new Error("Secure storage is unavailable. Unlock your system keychain and try again.");
  }
}

export const protection = {
  async seal(value: string) {
    await requireEncryption();
    return (await safeStorage.encryptStringAsync(value)).toString("base64");
  },
  async open(value: string) {
    await requireEncryption();
    return (await safeStorage.decryptStringAsync(Buffer.from(value, "base64"))).result;
  },
};

export async function storeKey(home: string, id: ApiId, key: string) {
  // Bind the provider inside the ciphertext so renaming a file can't redirect a key.
  try {
    const data = await protection.seal(JSON.stringify({ id, key }));
    save(file(home, id), data);
  } catch { throw new Error("Couldn’t save the encrypted key on this PC."); }
}

export async function readKey(home: string, id: ApiId) {
  if (!existsSync(file(home, id))) return "";
  try {
    const entry = JSON.parse(await protection.open(readFileSync(file(home, id), "utf8")));
    if (entry.id === id && typeof entry.key === "string") return entry.key as string;
  } catch { /* No raw crypto or parse errors cross IPC. */ }
  throw new Error("Couldn’t unlock the saved key. Enter it again on this PC.");
}

export function removeKey(home: string, id: ApiId) {
  const path = file(home, id);
  if (existsSync(path)) unlinkSync(path);
}
