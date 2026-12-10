import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { zipSync, strToU8 } from "fflate";
import type { PageReport } from "./types";
import { OFFLINE_DIR } from "./repository";

const REPORT_DIR = `${FileSystem.documentDirectory ?? ""}reports/`;

function base64(bytes: Uint8Array) {
  let out = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) out += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  return globalThis.btoa(out);
}

function safeJson(value: unknown) {
  return JSON.stringify(value, null, 2);
}

function fromBase64(value: string) {
  const raw = globalThis.atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}


export async function createRawBundle(reports: PageReport[]) {
  if (!FileSystem.documentDirectory) throw new Error("NO_STORAGE");
  await FileSystem.makeDirectoryAsync(REPORT_DIR, { intermediates: true }).catch(() => undefined);
  const generatedAt = new Date().toISOString();
  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(safeJson({ generatedAt, schemaVersion: 1, source: "mazvideo-webview", reportCount: reports.length, note: "Only data exposed by the current WebView is included; protected MediaSource/native storage is not readable from JavaScript." })),
    "reports/pages.json": strToU8(safeJson({ generatedAt, pages: reports })),
    "reports/summary.txt": strToU8(reports.map((r, i) => `صفحه ${i + 1}: ${r.title || r.url}\nURL: ${r.url}\nرسانه: ${r.media?.length ?? 0}\nلینک ویدئو: ${r.videoLinks?.length ?? 0}\nمنابع شبکه: ${r.resources?.length ?? 0}\n`).join("\n")),
  };
  const skipped: Array<{ name: string; reason: string }> = [];
  let localBytes = 0;
  const localNames = await FileSystem.readDirectoryAsync(OFFLINE_DIR).catch(() => [] as string[]);
  for (const localName of localNames) {
    if (localName.startsWith(".") || localName.endsWith(".part") || localName === ".manifest.json") continue;
    if (localBytes >= 100 * 1024 * 1024) { skipped.push({ name: localName, reason: "raw-zip-size-cap" }); continue; }
    try {
      const uri = `${OFFLINE_DIR}${localName}`;
      const info = await FileSystem.getInfoAsync(uri);
      const size = "size" in info && typeof info.size === "number" ? info.size : 0;
      if (!size || size > 100 * 1024 * 1024 - localBytes) { skipped.push({ name: localName, reason: "file-too-large-or-empty" }); continue; }
      const encoded = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      files[`raw/${localName}`] = fromBase64(encoded);
      localBytes += size;
    } catch { skipped.push({ name: localName, reason: "native-read-failed" }); }
  }
  files["manifest.json"] = strToU8(safeJson({ generatedAt, schemaVersion: 1, source: "mazvideo-webview", reportCount: reports.length, includedNativeBytes: localBytes, skippedNativeFiles: skipped, note: "Encrypted/protected bytes are included only when exposed to WebView/native storage; inaccessible MediaSource or DRM data is recorded as unavailable, not fabricated." }));
  reports.forEach((report, index) => {
    const pageName = `reports/page-${index + 1}`;
    files[`${pageName}-resources.json`] = strToU8(safeJson(report.resources ?? []));
    files[`${pageName}-media.json`] = strToU8(safeJson(report.media ?? []));
    files[`${pageName}-streams.json`] = strToU8(safeJson(report.streams ?? []));
    files[`${pageName}-network-payloads.json`] = strToU8(safeJson(report.networkPayloads ?? []));
    if (report.diagnostics?.html) files[`${pageName}.html`] = strToU8(report.diagnostics.html);
    if (report.diagnostics?.bodyText) files[`${pageName}-body.txt`] = strToU8(report.diagnostics.bodyText);
    (report.networkPayloads ?? []).forEach((payload, payloadIndex) => {
      if (payload.body) files[`${pageName}-network-${payloadIndex + 1}.raw`] = strToU8(payload.body);
    });
  });
  const archive = zipSync(files, { level: 6 });
  const name = `mazvideo-raw-report-${generatedAt.replace(/[:.]/g, "-")}.zip`;
  const uri = `${REPORT_DIR}${name}`;
  await FileSystem.writeAsStringAsync(uri, base64(archive), { encoding: FileSystem.EncodingType.Base64 });
  return { uri, name, sizeBytes: archive.byteLength };
}

export async function shareRawBundle(uri: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error("SHARING_UNAVAILABLE");
  await Sharing.shareAsync(uri, { mimeType: "application/zip", dialogTitle: "اشتراک‌گذاری گزارش خام ماز ویدیو", UTI: "public.zip-archive" });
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
