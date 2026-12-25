/** Slipbook encrypted archive envelope v1. The whole ZIP is authenticated. */
const MAGIC = new TextEncoder().encode("SLIPBK01");
const HEADER_SIZE = MAGIC.length + 16 + 12;
const TAG_SIZE = 16;
const ITERATIONS = 600_000;
export const MAX_ENCRYPTED_ZIP_BYTES = 100 * 1024 * 1024;
export class BackupPasswordRequired extends Error {
  constructor() { super("This backup is encrypted. Enter its password."); this.name = "BackupPasswordRequired"; }
}
export async function isEncryptedBackup(blob: Blob): Promise<boolean> {
  const prefix = new Uint8Array(await blob.slice(0, MAGIC.length).arrayBuffer());
  return prefix.length === MAGIC.length && MAGIC.every((b, i) => prefix[i] === b);
}
function webCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error("Backup encryption requires HTTPS and Web Crypto.");
  return globalThis.crypto;
}
async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, usage: "encrypt" | "decrypt") {
  const subtle = webCrypto().subtle;
  const source = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey({name:"PBKDF2", hash:"SHA-256", salt, iterations:ITERATIONS}, source, {name:"AES-GCM", length:256}, false, [usage]);
}
export async function encryptBackupZip(zip: Blob, password: string): Promise<Blob> {
  if (password.length < 12 || password.length > 256) throw new Error("Use a backup password of 12-256 characters.");
  if (zip.size > MAX_ENCRYPTED_ZIP_BYTES) throw new Error("Encrypted backups are limited to 100 MB. Export an unencrypted ZIP instead.");
  const crypto = webCrypto();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = new Uint8Array(HEADER_SIZE);
  header.set(MAGIC); header.set(salt, MAGIC.length); header.set(iv, MAGIC.length + 16);
  const key = await deriveKey(password, salt, "encrypt");
  const encrypted = await crypto.subtle.encrypt({name:"AES-GCM", iv, additionalData:header, tagLength:128}, key, await zip.arrayBuffer());
  return new Blob([header, encrypted], {type:"application/octet-stream"});
}
export async function decryptBackupZip(file: Blob, password?: string): Promise<Blob> {
  if (!await isEncryptedBackup(file)) throw new Error("Unknown encrypted backup format.");
  if (!password) throw new BackupPasswordRequired();
  if (password.length > 256 || file.size < HEADER_SIZE + TAG_SIZE || file.size > MAX_ENCRYPTED_ZIP_BYTES + HEADER_SIZE + TAG_SIZE) throw new Error("Invalid encrypted backup size or password.");
  const header = new Uint8Array(await file.slice(0, HEADER_SIZE).arrayBuffer());
  const salt = header.slice(MAGIC.length, MAGIC.length + 16);
  const iv = header.slice(MAGIC.length + 16);
  const key = await deriveKey(password, salt, "decrypt");
  try {
    const decrypted = await webCrypto().subtle.decrypt({name:"AES-GCM", iv, additionalData:header, tagLength:128}, key, await file.slice(HEADER_SIZE).arrayBuffer());
    return new Blob([decrypted], {type:"application/zip"});
  } catch { throw new Error("Incorrect backup password or damaged encrypted file."); }
}
