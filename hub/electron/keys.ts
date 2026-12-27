import { safeStorage } from "electron";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { pathIn, save } from "@alrai/kit";
import { isApi, type ApiId } from "@alrai/ai/catalog";

function file(home: string, id: ApiId) {
  if (!isApi(id)) throw new Error("Choose an API provider.");
  return pathIn(home, "hub/keys/" + id + ".enc");
}

async function requireEncryption() {
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
    throw new Error("Secure storage is unavailable. Unlock your system keychain and try again.");
  }
}

export async function storeKey(home: string, id: ApiId, key: string) {
  await requireEncryption();
  // Bind the provider inside the ciphertext so renaming a file can't redirect a key.
  try {
    const data = await safeStorage.encryptStringAsync(JSON.stringify({ id, key }));
    save(file(home, id), data.toString("base64"));
  } catch { throw new Error("Couldn’t save the encrypted key on this PC."); }
}

export async function readKey(home: string, id: ApiId) {
  if (!existsSync(file(home, id))) return "";
  await requireEncryption();
  try {
    const data = Buffer.from(readFileSync(file(home, id), "utf8"), "base64");
    const entry = JSON.parse((await safeStorage.decryptStringAsync(data)).result);
    if (entry.id === id && typeof entry.key === "string") return entry.key as string;
  } catch { /* No raw crypto or parse errors cross IPC. */ }
  throw new Error("Couldn’t unlock the saved key. Enter it again on this PC.");
}

export function removeKey(home: string, id: ApiId) {
  const path = file(home, id);
  if (existsSync(path)) unlinkSync(path);
}
