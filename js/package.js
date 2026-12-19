// Firmware packages: addresses in file names, partition tables, NVS protection, SHA256SUMS, zip files.
// No DOM here, so it can be unit-tested.

// "0x20000_firmware.bin", "app@0x10000.bin", "boot-0x0.bin" -> address. NaN if the name has none.
export function addrFromName(name) {
  const base = String(name).split(/[\\/]/).pop();
  const m = /(?:^|[_\-@\s.(])0x([0-9a-f]{1,8})(?=[_\-@\s.)]|$)/i.exec(base);
  return m ? parseInt(m[1], 16) : NaN;
}

// ---------- partition table ----------
const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
const APP = 0x00, DATA = 0x01;
const DATA_SUB = { 0x00: 'otadata', 0x01: 'phy', 0x02: 'nvs', 0x03: 'coredump', 0x04: 'nvs_keys', 0x06: 'undefined', 0x80: 'esphttpd', 0x81: 'fat', 0x82: 'spiffs', 0x83: 'littlefs' };
const appSub = (s) => (s === 0x00 ? 'factory' : s >= 0x10 && s < 0x20 ? 'ota_' + (s - 0x10) : s === 0x20 ? 'test' : 'app');

// Entries of a partition table at offset o of d (the table itself, or a merged image at 0x8000).
export function parsePartitions(d, o = 0) {
  if (!d || d.length < o + 32) return null;
  const out = [];
  for (let p = o; p + 32 <= d.length && p < o + 0xC00; p += 32) {
    if (d[p] !== 0xAA || d[p + 1] !== 0x50) break; // 0xEBEB = MD5 row, 0xFFFF = end
    const type = d[p + 2], sub = d[p + 3], offset = u32(d, p + 4), size = u32(d, p + 8);
    let label = '';
    for (let i = 12; i < 28 && d[p + i] >= 0x20 && d[p + i] < 0x7F; i++) label += String.fromCharCode(d[p + i]);
    if (type === 0xFF || offset === 0xFFFFFFFF || size === 0xFFFFFFFF || !size) break; // erased or garbage row
    out.push({
      label: label || `${type}/${sub}`, type, subtype: sub,
      kind: type === APP ? appSub(sub) : type === DATA ? DATA_SUB[sub] ?? 'data' : 'custom',
      app: type === APP,
      offset, size,
    });
  }
  return out.length ? out : null;
}

export const nvsOf = (parts) => parts?.find((p) => p.type === DATA && p.subtype === 0x02) ?? null;
export const otadataOf = (parts) => parts?.find((p) => p.type === DATA && p.subtype === 0x00) ?? null;
// Where a single app goes: factory if there is one, else ota_0.
export const firstAppOf = (parts) => parts?.find((p) => p.app && p.subtype === 0x00) ?? parts?.find((p) => p.app && p.subtype === 0x10) ?? parts?.find((p) => p.app) ?? null;
export const partAt = (parts, offset) => parts?.find((p) => p.offset === offset) ?? null;
export const partsSummary = (parts) => parts.map((p) => `${p.label} ${'0x' + p.offset.toString(16).toUpperCase()} (${Math.round(p.size / 1024)} KB)`).join(', ');

// Default NVS when nothing better is known (ESP-IDF and Arduino default tables).
export const DEFAULT_NVS = { label: 'nvs', offset: 0x9000, size: 0x5000, guess: true };

// The partition table that the selected files will put on the board, if they carry one.
export function tableFromFiles(files) {
  for (const f of files) {
    if (f.skip) continue;
    if (f.kind === 'partitions') { const t = parsePartitions(f.data); if (t) return t; }
    if (f.kind === 'merged' && f.offset === 0) { const t = parsePartitions(f.data, 0x8000); if (t) return t; }
  }
  return null;
}

const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
// Files whose bytes land on the region [r.offset, r.offset + r.size).
export const filesOver = (files, r) => files.filter((f) => !f.skip && Number.isFinite(f.offset) && overlaps(f.offset, f.offset + f.data.length, r.offset, r.offset + r.size));

// True when every byte is 0xFF (erased flash).
export const blank = (d) => d.every((b) => b === 0xFF);

// Plan for keeping the configuration (NVS) across a flash.
// boardNvs: NVS on the board now; newNvs: NVS in the table being written (or the same).
// Returns { backup, restore: 'none'|'patch'|'append', reason }.
export function nvsPlan(files, { erase, boardNvs, newNvs }) {
  const target = newNvs ?? boardNvs;
  if (!boardNvs || !target) return { backup: false, restore: 'none', reason: 'no-table' };
  // The user is writing an NVS image on purpose (restoring a copy): leave it alone.
  if (files.some((f) => !f.skip && f.kind === 'nvs')) return { backup: false, restore: 'none', reason: 'nvs-file' };
  const over = filesOver(files, target);
  if (erase) return { backup: true, restore: over.length ? 'patch' : 'append', target };
  if (over.length) return { backup: true, restore: 'patch', target };
  return { backup: true, restore: 'none', target }; // a copy anyway, like the script does
}

// Puts the saved NVS back into the data that will be written. Returns the new file list.
export function applyNvs(files, backup, target, mode) {
  const len = Math.min(backup.length, target.size);
  if (mode === 'append') return [...files, { name: 'NVS (copia salvata)', kind: 'nvs', offset: target.offset, data: backup.slice(0, len) }];
  return files.map((f) => {
    if (f.skip || !overlaps(f.offset, f.offset + f.data.length, target.offset, target.offset + len)) return f;
    const data = f.data.slice();
    for (let i = 0; i < len; i++) {
      const j = target.offset + i - f.offset;
      if (j >= 0 && j < data.length) data[j] = backup[i];
    }
    return { ...f, data };
  });
}

// ---------- SHA256SUMS ----------
// "<64 hex>  name" or "<64 hex> *name" (sha256sum), also "name: <hex>" and certutil-style blocks.
export function parseSums(text) {
  const out = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    let m = /^\s*([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line);
    if (m) { out.set(m[2].split(/[\\/]/).pop().toLowerCase(), m[1].toLowerCase()); continue; }
    m = /^\s*(.+?)\s*[:=]\s*([0-9a-f]{64})\s*$/i.exec(line);
    if (m) out.set(m[1].split(/[\\/]/).pop().toLowerCase(), m[2].toLowerCase());
  }
  return out;
}

export async function sha256(data) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- which files of a package are not for USB ----------
export const isSums = (name) => /sha256|checksum|sums?\.txt$/i.test(name) && /\.(txt|sha256|sum)$/i.test(name);
export const isDoc = (name) => /\.(md|txt|pdf|html?|bat|cmd|sh|ps1|py|json|csv|ini|cfg|log)$/i.test(name) && !isSums(name);
export const isOtaName = (name) => /(^|[_\-.\s])ota([_\-.\s]|$)/i.test(name.replace(/\.bin$/i, '') + '.') && !/ota_?data/i.test(name);

// ---------- zip ----------
// Reads a .zip with the browser's own inflater. Returns [{ name, data }] for files, folders skipped.
export async function unzip(buf) {
  const d = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const u16 = (o) => d[o] | (d[o + 1] << 8);
  let eocd = -1;
  for (let o = d.length - 22; o >= Math.max(0, d.length - 0x10000 - 22); o--) {
    if (u32(d, o) === 0x06054b50) { eocd = o; break; }
  }
  if (eocd < 0) throw new Error('zip non valido');
  const count = u16(eocd + 10);
  let p = u32(d, eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (u32(d, p) !== 0x02014b50) throw new Error('zip non valido');
    const method = u16(p + 10), csize = u32(d, p + 20), nlen = u16(p + 28), elen = u16(p + 30), clen = u16(p + 32), local = u32(d, p + 42);
    const name = new TextDecoder().decode(d.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/') || /(^|\/)(__MACOSX|\.)/.test(name)) continue;
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const raw = d.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error(`${name}: compressione non supportata`);
    out.push({ name: name.split('/').pop(), path: name, data });
  }
  return out;
}

// ---------- firmware version (esp_app_desc_t) ----------
// ESP-IDF (and Arduino, which is built on it) put a description right after the first segment header:
// magic 0xABCD5432, then version, project name, build time and date, IDF version.
const APP_DESC_MAGIC = 0xABCD5432;
export function appInfo(d, o = 0) {
  if (!d || d.length < o + 176 || d[o] !== 0xE9 || u32(d, o + 32) !== APP_DESC_MAGIC) return null;
  const str = (at, n) => {
    let s = '';
    for (let i = 0; i < n && d[o + at + i]; i++) { const c = d[o + at + i]; if (c < 0x20 || c > 0x7E) return s.trim(); s += String.fromCharCode(c); }
    return s.trim();
  };
  const info = { version: str(48, 32), project: str(80, 32), time: str(112, 16), date: str(128, 16), idf: str(144, 32) };
  return info.version || info.project ? info : null;
}

// Projects whose name says nothing about the firmware (Arduino core builds).
const GENERIC = /^(arduino-lib-builder|app-template|main|esp-idf)$/i;
export function versionLabel(info) {
  if (!info) return '';
  const name = info.project && !GENERIC.test(info.project) ? info.project : '';
  return [name, info.version].filter(Boolean).join(' ');
}

// -1, 0, 1 for dotted versions ("2.0.1" vs "v2.0.0-3-gabc"); null when they are not comparable.
export function compareVersions(a, b) {
  const num = (v) => (/(\d+(?:\.\d+)*)/.exec(String(v)) || [])[1]?.split('.').map(Number);
  const x = num(a), y = num(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Which app the bootloader starts: from the two otadata entries (highest valid sequence number).
// Display only: the CRC is not checked.
export function activeApp(parts, otadata) {
  if (!parts) return null;
  const otas = parts.filter((p) => p.app && p.subtype >= 0x10 && p.subtype < 0x20).sort((a, b) => a.subtype - b.subtype);
  const factory = parts.find((p) => p.app && p.subtype === 0x00) ?? null;
  let best = 0;
  if (otadata && otas.length) {
    for (const at of [0, 0x1000]) {
      if (otadata.length < at + 32) continue;
      const seq = u32(otadata, at), state = u32(otadata, at + 24);
      if (seq && seq !== 0xFFFFFFFF && state !== 3 && state !== 4 && seq > best) best = seq; // 3 invalid, 4 aborted
    }
  }
  if (best) return otas[(best - 1) % otas.length];
  return factory ?? otas[0] ?? null;
}

// The app a set of files makes the board start, with its version (after a flash).
export function appAfterFlash(files, before) {
  const table = tableFromFiles(files) ?? before.partitions;
  if (!table) return null;
  const resetsChoice = files.some((f) => f.kind === 'otadata' || (f.kind === 'merged' && f.offset === 0));
  const target = resetsChoice ? firstAppOf(table) : (before.running?.label && table.find((p) => p.label === before.running.label)) || firstAppOf(table);
  if (!target) return null;
  for (const f of files) {
    if (f.offset === target.offset) { const i = appInfo(f.data); if (i) return { label: target.label, ...i }; }
    if (f.offset < target.offset && f.offset + f.data.length > target.offset + 176) { const i = appInfo(f.data, target.offset - f.offset); if (i) return { label: target.label, ...i }; }
  }
  return before.running?.label === target.label ? before.running : null;
}
