// Chip table, firmware image analysis and address checks. No DOM here, so it can be unit-tested.
import { addrFromName, appInfo, parsePartitions, firstAppOf } from './package.js';

export const hex = (n) => '0x' + n.toString(16).toUpperCase();
export const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(2) + ' MB' : (n / 1024).toFixed(1) + ' KB');

// id = image header chip id; boot = second-stage bootloader address in flash.
export const CHIPS = [
  { id: 0, name: 'ESP32', boot: 0x1000 },
  { id: 2, name: 'ESP32-S2', boot: 0x1000 },
  { id: 5, name: 'ESP32-C3', boot: 0x0 },
  { id: 9, name: 'ESP32-S3', boot: 0x0 },
  { id: 12, name: 'ESP32-C2', boot: 0x0 },
  { id: 13, name: 'ESP32-C6', boot: 0x0 },
  { id: 16, name: 'ESP32-H2', boot: 0x0 },
  { id: 18, name: 'ESP32-P4', boot: 0x2000 },
  { id: 20, name: 'ESP32-C61', boot: 0x0 },
  { id: 23, name: 'ESP32-C5', boot: 0x2000 },
];
export const ESP8266 = { id: null, name: 'ESP8266', boot: 0x0 };

export const chipById = (id) => CHIPS.find((c) => c.id === id) ?? null;

const norm = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const BY_LENGTH = [...CHIPS, ESP8266].sort((a, b) => b.name.length - a.name.length);
// "ESP32-C3 (QFN32) (revision v0.4)" -> ESP32-C3. Longest name first, so ESP32-C61 wins over ESP32-C6.
export const chipByName = (name) => (name ? BY_LENGTH.find((c) => norm(name).startsWith(norm(c.name))) ?? null : null);

// Reads an ESP image header at offset o. ESP32-family images carry an extended header
// with the chip id and zeroed reserved bytes; ESP8266 images don't.
function header(d, o) {
  if (d.length < o + 24 || d[o] !== 0xE9) return null;
  const id = d[o + 12] | (d[o + 13] << 8);
  const extended = (d[o + 19] | d[o + 20] | d[o + 21] | d[o + 22]) === 0 && d[o + 23] <= 1;
  if (!extended) return { chip: ESP8266 };
  return { chip: chipById(id) ?? { id, name: 'chip id ' + id, boot: null, unknown: true } };
}

export const KIND_LABEL = {
  merged: 'Immagine unica',
  partitions: 'Tabella partizioni',
  otadata: 'OTA data',
  nvs: 'Configurazione (NVS)',
  bootloader: 'Bootloader',
  app: 'Applicazione',
  app8266: 'Firmware ESP8266',
  unknown: 'Formato sconosciuto',
};

// Guesses what a .bin is and where it goes, from its name and content.
// An address in the name ("0x20000_firmware.bin") wins: whoever built the package knows best.
export function analyze(name, d) {
  const r = guess(name, d);
  const a = addrFromName(name);
  // Version written in the firmware (esp_app_desc_t), for an app or the app inside a merged image.
  let app = null;
  if (r.kind === 'app') app = appInfo(d);
  if (r.kind === 'merged') { const p = firstAppOf(parsePartitions(d, 0x8000)); if (p && p.offset < d.length) app = appInfo(d, p.offset); }
  return { ...r, app, ...(Number.isFinite(a) ? { offset: a, named: true } : { named: false }) };
}

function guess(name, d) {
  const n = name.toLowerCase();
  const partTableAt = (o) => d.length > o + 1 && d[o] === 0xAA && d[o + 1] === 0x50;
  if (partTableAt(0x8000)) {
    for (const o of [0x0, 0x1000, 0x2000]) {
      const h = header(d, o);
      if (h) return { kind: 'merged', offset: 0x0, chip: h.chip };
    }
  }
  if (partTableAt(0)) return { kind: 'partitions', offset: 0x8000, chip: null };
  if (n.includes('boot_app0')) return { kind: 'otadata', offset: 0xE000, chip: null };
  if (n.includes('ota_data') || n.includes('otadata')) return { kind: 'otadata', offset: 0xD000, chip: null };
  if (/nvs/.test(n) && d[0] !== 0xE9) return { kind: 'nvs', offset: 0x9000, chip: null };
  const h = header(d, 0);
  if (h && h.chip === ESP8266) return { kind: 'app8266', offset: 0x0, chip: ESP8266 };
  if (h && (n.includes('bootloader') || d.length < 0x8000)) return { kind: 'bootloader', offset: h.chip.boot ?? 0x0, chip: h.chip };
  if (h) return { kind: 'app', offset: 0x10000, chip: h.chip };
  return { kind: 'unknown', offset: 0x10000, chip: null };
}

export function parseAddr(s) {
  const t = String(s).trim().replace(/_/g, '');
  return /^(0x)?[0-9a-f]+$/i.test(t) ? parseInt(t.replace(/^0x/i, ''), 16) : NaN;
}

const MAX_FLASH = 0x1000000; // 16 MB

// Checks that need only the files. Returns [{level: 'err'|'warn', text}] and whether flashing must be blocked.
export function checkFiles(files) {
  const msgs = [];
  const err = (text) => msgs.push({ level: 'err', text });
  const warn = (text) => msgs.push({ level: 'warn', text });
  for (const f of files) {
    if (!Number.isFinite(f.offset)) { err(`${f.name}: indirizzo non valido, scrivilo in esadecimale (es. 0x10000).`); continue; }
    if (f.offset % 0x1000) err(`${f.name}: l'indirizzo deve essere multiplo di 0x1000.`);
    if (f.offset + f.data.length > MAX_FLASH) warn(`${f.name} va oltre i 16 MB: controlla l'indirizzo.`);
    if (f.chip?.unknown) warn(`${f.name}: chip non riconosciuto (${f.chip.name}).`);
    if (f.kind === 'merged' && f.offset !== 0) warn(`${f.name} è un'immagine unica: di solito va a 0x0.`);
    if (f.kind === 'bootloader' && f.chip?.boot != null && f.offset !== f.chip.boot) warn(`Su ${f.chip.name} il bootloader va a ${hex(f.chip.boot)}.`);
    if (f.kind === 'app' && f.offset < 0x8000) warn(`${f.name} sembra un'app: così in basso sovrascrive il bootloader. Di solito va a 0x10000.`);
  }
  const chips = [...new Set(files.filter((f) => f.chip && !f.chip.unknown).map((f) => f.chip.name))];
  if (chips.length > 1) err(`I file sono compilati per chip diversi: ${chips.join(', ')}.`);
  const sorted = files.filter((f) => Number.isFinite(f.offset)).sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (a.offset + a.data.length > b.offset) err(`${a.name} si sovrappone a ${b.name}.`);
  }
  return { msgs, block: msgs.some((m) => m.level === 'err') };
}

// Checks against the chip that answered over USB. Any message here stops the flash.
export function checkAgainstChip(files, chip) {
  if (!chip) return [];
  const out = [];
  for (const f of files) {
    if (f.chip && !f.chip.unknown && f.chip.name !== chip.name) out.push(`${f.name} è compilato per ${f.chip.name}, ma la scheda è ${chip.name}.`);
    if (f.kind === 'bootloader' && f.offset !== chip.boot) out.push(`Su ${chip.name} il bootloader va a ${hex(chip.boot)}, non a ${hex(f.offset)}.`);
    if (f.kind === 'merged' && f.offset !== 0) out.push(`${f.name} è un'immagine unica e va scritta a 0x0.`);
  }
  return out;
}
