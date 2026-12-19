// Talking to the ROM bootloader: connect, read everything we can about the board, and guess what it is.
import { libs } from './libs.js';
import { chipByName } from './chips.js';
import { parsePartitions, otadataOf, activeApp, appInfo } from './package.js';
import { driverFor } from './ports.js';

const sizeToBytes = (s) => {
  const m = /^(\d+)\s*(KB|MB)$/i.exec(s ?? '');
  return m ? Number(m[1]) * (m[2].toUpperCase() === 'MB' ? 1048576 : 1024) : null;
};

// Opens the bootloader and returns the loader plus what the chip told us.
// The caller must call transport.disconnect() when done.
export async function connectLoader(conn, { manual = false, baud = 115200, terminal }) {
  const { ESPLoader, Transport } = libs.esptool;
  const info = { desc: null, chip: null, features: [], crystal: null, mac: null, flashSize: null, flashBytes: null, partitions: null, partError: null, running: null };
  // esptool-js reports details only as log lines: read them on the way through.
  const parse = (s) => {
    let m;
    if ((m = /^Features: (.+)$/.exec(s))) info.features = m[1].split(/,\s*/).filter(Boolean);
    else if ((m = /^Crystal is (\d+)\s*MHz/i.exec(s))) info.crystal = Number(m[1]);
    else if ((m = /^MAC: ([0-9a-f:]{17})/i.exec(s))) info.mac = m[1].toUpperCase();
  };
  const term = {
    clean() { terminal?.clean?.(); },
    writeLine(s) { parse(String(s)); terminal?.writeLine?.(s); },
    write(s) { terminal?.write?.(s); },
  };
  const transport = new Transport(conn.port, false);
  try {
    const loader = new ESPLoader({ transport, baudrate: conn.nativeUsb ? 115200 : baud, terminal: term, debugLogging: false });
    info.desc = await loader.main(manual ? 'no_reset' : 'default_reset');
    info.chip = chipByName(loader.chip?.CHIP_NAME) ?? chipByName(info.desc);
    try {
      info.flashSize = await loader.detectFlashSize();
      info.flashBytes = sizeToBytes(info.flashSize);
    } catch { /* some chips or stubs don't answer: not fatal */ }
    // The partition table tells where the configuration (NVS) and the apps live.
    try {
      info.partitions = parsePartitions(await loader.readFlash(0x8000, 0xC00));
    } catch (e) {
      info.partitions = null;
      info.partError = String(e?.message ?? e);
    }
    // The firmware the board runs now: the app that otadata selects, and its version.
    if (info.partitions) {
      try {
        const od = otadataOf(info.partitions);
        const sel = od ? await loader.readFlash(od.offset, 0x1020) : null;
        const app = activeApp(info.partitions, sel);
        const desc = app ? appInfo(await loader.readFlash(app.offset, 0x100)) : null;
        info.running = app ? { label: app.label, ...(desc ?? {}) } : null;
      } catch { /* display only */ }
    }
    return { loader, transport, info };
  } catch (e) {
    try { await transport.disconnect(); } catch { /* ignore */ }
    throw e;
  }
}

// Reads the board and puts it back to running its firmware.
export async function probe(conn, opts = {}) {
  const { loader, transport, info } = await connectLoader(conn, opts);
  try {
    await loader.after('hard_reset', conn.usbOtg);
  } catch { /* the board may already be gone */ }
  try { await transport.disconnect(); } catch { /* re-enumerated */ }
  return info;
}

// Fastest safe flashing speed for the USB bridge on the board.
export function autoFlashBaud(conn) {
  if (conn.nativeUsb) return 115200; // ignored by Espressif's USB
  const d = driverFor(conn.vid, conn.pid);
  if (d === 'cp210x' || d === 'ftdi') return 921600;
  if (d === 'cdc' && conn.vid === 0x1A86) return 921600; // CH9102, CH343
  return 460800; // CH340 and unknown bridges
}

export const BRIDGE_NAME = (conn) => {
  if (!conn || conn.vid == null) return 'Porta seriale';
  if (conn.vid === 0x303A) return conn.pid === 0x0002 ? 'USB OTG nativa (download)' : 'USB nativa Espressif';
  const d = driverFor(conn.vid, conn.pid);
  if (d === 'cp210x') return 'Silicon Labs CP210x';
  if (d === 'ch34x') return 'WCH CH340';
  if (d === 'ftdi') return 'FTDI';
  if (conn.vid === 0x1A86) return conn.pid === 0x55D3 ? 'WCH CH343' : 'WCH CH9102';
  return 'Seriale USB';
};

// A cautious guess at the board model, worded as a guess.
export function guessBoard(conn, chip) {
  if (!conn) return '';
  const pn = conn.device?.productName ?? '';
  const generic = /usb jtag|serial|uart|cp21|ch34|ch91|usb2\.0|usb 2\.0|single|bridge|^usb$/i.test(pn);
  if (pn && !generic) return pn; // boards with their own USB stack often say their name
  const name = chip?.name;
  if (conn.vid === 0x303A && conn.pid === 0x0002) return 'ESP32-S2/S3 in modalità download';
  if (conn.vid === 0x303A) {
    const map = {
      'ESP32-C3': 'Seeed XIAO ESP32-C3, C3 SuperMini o simili',
      'ESP32-S3': 'XIAO ESP32-S3, S3 DevKitC (porta USB) o simili',
      'ESP32-C6': 'XIAO ESP32-C6, C6 DevKitC o simili',
      'ESP32-H2': 'ESP32-H2 DevKitM o simili',
      'ESP32-C5': 'ESP32-C5 DevKitC o simili',
      'ESP32-C61': 'ESP32-C61 DevKitC o simili',
      'ESP32-P4': 'ESP32-P4 Function EV o simili',
    };
    return map[name] ?? 'Scheda con USB nativa Espressif';
  }
  const d = driverFor(conn.vid, conn.pid);
  if (name === 'ESP8266') return d === 'ch34x' ? 'Wemos D1 mini, NodeMCU v3 o simili' : 'NodeMCU / ESP-12 o simili';
  if (name === 'ESP32') return d === 'cp210x' ? 'ESP32 DevKitC, NodeMCU-32S o simili' : d === 'ch34x' ? 'ESP32 DevKit con CH340' : 'ESP32 DevKit';
  if (name) return `${name} DevKit (porta UART)`;
  return 'Scheda ESP';
}

// Short label for the chip art: "C3", "S3", "32", "8266".
export const chipShort = (chip) => {
  if (!chip) return '';
  if (chip.name === 'ESP8266') return '8266';
  if (chip.name === 'ESP32') return '32';
  return chip.name.replace('ESP32-', '');
};
