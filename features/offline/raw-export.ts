import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { zipSync, strToU8 } from "fflate";
import type { PageReport } from "./types";
import { OFFLINE_DIR } from "./repository";

const RAW_DIR = `${FileSystem.documentDirectory ?? ""}reports/`;
const NATIVE_CAP = 100 * 1024 * 1024;

function base64(bytes: Uint8Array) {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) out += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  return globalThis.btoa(out);
}

function json(value: unknown) { return JSON.stringify(value, null, 2); }
function bytesFromBase64(value: string) {
  const raw = globalThis.atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
function addText(files: Record<string, Uint8Array>, name: string, value: unknown) {
  files[name] = strToU8(typeof value === "string" ? value : json(value));
}

/**
 * Builds one raw bundle from everything the WebView/native layer actually exposed.
 * JSON files here are only indexes/metadata; binary and extensionless bytes are kept
 * as .raw/.bin entries and are never filtered by MIME or filename extension.
 */
export async function createRawBundle(reports: PageReport[]) {
  if (!FileSystem.documentDirectory) throw new Error("NO_STORAGE");
  await FileSystem.makeDirectoryAsync(RAW_DIR, { intermediates: true }).catch(() => undefined);
  const generatedAt = new Date().toISOString();
  const files: Record<string, Uint8Array> = {};
  const skipped: Array<{ name: string; reason: string }> = [];
  let nativeBytes = 0;

  addText(files, "manifest.json", { generatedAt, schemaVersion: 2, source: "mazvideo-raw-accessible-data", reportCount: reports.length, note: "این ZIP فقط داده و bytes قابل‌دسترسی WebView/native را نگه می‌دارد؛ DRM و MediaSource غیرقابل‌دسترسی جعل یا رمزگشایی نمی‌شوند." });
  addText(files, "indexes/pages.json", { generatedAt, pages: reports.map(({ diagnostics: _diagnostics, ...page }) => page) });
  addText(files, "indexes/diagnostics.json", reports.map((report, index) => ({ index: index + 1, url: report.url, diagnostics: report.diagnostics ?? {} })));

  reports.forEach((report, index) => {
    const page = `pages/page-${index + 1}`;
    addText(files, `${page}-metadata.json`, { id: report.id, url: report.url, title: report.title, capturedAt: report.capturedAt, media: report.media, videoLinks: report.videoLinks, resources: report.resources, streams: report.streams, storage: report.storage, bridge: report.bridge });
    if (report.diagnostics?.html) addText(files, `${page}.html.raw`, report.diagnostics.html);
    if (report.diagnostics?.bodyText) addText(files, `${page}-body.raw`, report.diagnostics.bodyText);
    (report.networkPayloads ?? []).forEach((payload, payloadIndex) => {
      const base = `${page}-network-${payloadIndex + 1}`;
      addText(files, `${base}-metadata.json`, { url: payload.url, contentType: payload.contentType, byteLength: payload.byteLength, encoding: payload.encoding, preview: payload.preview });
      if (payload.bodyBase64) files[`${base}.bin`] = bytesFromBase64(payload.bodyBase64);
      else if (payload.body) addText(files, `${base}.raw`, payload.body);
    });
    (report.storageSnapshots ?? []).forEach((snapshot, snapshotIndex) => {
      const name = String(snapshot.name || `entry-${snapshotIndex + 1}`).replace(/[^\w\u0600-\u06ff.() _-]+/g, "_").slice(0, 120);
      if (snapshot.dataBase64) files[`${page}-storage-${snapshotIndex + 1}-${name}.bin`] = bytesFromBase64(snapshot.dataBase64);
      else if (snapshot.data) addText(files, `${page}-storage-${snapshotIndex + 1}-${name}.raw`, snapshot.data);
    });
  });

  const localNames = await FileSystem.readDirectoryAsync(OFFLINE_DIR).catch(() => [] as string[]);
  for (const localName of localNames) {
    if (localName.startsWith(".") || localName.endsWith(".part") || localName === ".manifest.json") continue;
    if (nativeBytes >= NATIVE_CAP) { skipped.push({ name: localName, reason: "raw-zip-size-cap" }); continue; }
    try {
      const uri = `${OFFLINE_DIR}${localName}`;
      const info = await FileSystem.getInfoAsync(uri);
      const size = "size" in info && typeof info.size === "number" ? info.size : 0;
      if (!size) { skipped.push({ name: localName, reason: "empty-or-size-unavailable" }); continue; }
      if (size > NATIVE_CAP - nativeBytes) { skipped.push({ name: localName, reason: "file-exceeds-remaining-cap" }); continue; }
      const encoded = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      files[`native/${localName}.bin`] = bytesFromBase64(encoded);
      nativeBytes += size;
    } catch { skipped.push({ name: localName, reason: "native-read-failed" }); }
  }

  files["manifest.json"] = strToU8(json({ generatedAt, schemaVersion: 2, source: "mazvideo-raw-accessible-data", reportCount: reports.length, nativeBytes, nativeFileCap: NATIVE_CAP, includedEntries: Object.keys(files).length + 1, skipped, limitations: ["داده‌های رمزگشایی‌نشده فقط در صورت exposure به‌صورت raw bytes وارد می‌شوند.", "DRM/MediaSource و storage داخلی غیرقابل‌دسترسی قابل استخراج نیستند."] }));
  const archive = zipSync(files, { level: 6 });
  const name = `mazvideo-raw-${generatedAt.replace(/[:.]/g, "-")}.zip`;
  const uri = `${RAW_DIR}${name}`;
  await FileSystem.writeAsStringAsync(uri, base64(archive), { encoding: FileSystem.EncodingType.Base64 });
  return { uri, name, sizeBytes: archive.byteLength };
}

export async function shareRawBundle(uri: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error("SHARING_UNAVAILABLE");
  await Sharing.shareAsync(uri, { mimeType: "application/zip", dialogTitle: "اشتراک‌گذاری ZIP خام ماز ویدیو", UTI: "public.zip-archive" });
}

export async function saveRawBundleToDownloads(uri: string, name: string) {
  const saf = FileSystem.StorageAccessFramework;
  const permission = await saf.requestDirectoryPermissionsAsync();
  if (!permission.granted) throw new Error("DOWNLOADS_PERMISSION_DENIED");
  const target = await saf.createFileAsync(permission.directoryUri, name, "application/zip");
  const content = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  await FileSystem.writeAsStringAsync(target, content, { encoding: FileSystem.EncodingType.Base64 });
  return target;
}
