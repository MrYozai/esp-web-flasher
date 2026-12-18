// Flashing with esptool-js: connect, check the chip against the files, write, verify, reset.
import { libs } from './libs.js';
import { chipByName, checkAgainstChip, hex } from './chips.js';

export class FlashAbort extends Error {}

export async function flash({ conn, files, erase, manual, baud, terminal, onStatus, onProgress, onChip }) {
  const { ESPLoader, Transport } = libs.esptool;
  const transport = new Transport(conn.port, false);
  try {
    const loader = new ESPLoader({
      transport,
      // Espressif's own USB ignores the baud rate: staying at 115200 avoids a needless reopen.
      baudrate: conn.nativeUsb ? 115200 : baud,
      terminal,
      debugLogging: false,
    });
    onStatus('Collegamento alla scheda…');
    const desc = await loader.main(manual ? 'no_reset' : 'default_reset');
    const chip = chipByName(loader.chip?.CHIP_NAME) ?? chipByName(desc);
    onChip(desc, chip);

    const problems = checkAgainstChip(files, chip);
    if (problems.length) {
      try { await loader.after('hard_reset', conn.usbOtg); } catch { /* leave it in the bootloader */ }
      throw new FlashAbort(problems.join(' ') + ' Non ho scritto nulla.');
    }

    const list = [...files].sort((a, b) => a.offset - b.offset);
    const total = list.reduce((s, f) => s + f.data.length, 0);
    const before = list.map((_, i) => list.slice(0, i).reduce((s, f) => s + f.data.length, 0));
    onStatus(erase ? 'Cancello tutta la flash… (può richiedere un po\')' : 'Scrittura in corso…');
    if (!libs.md5) terminal.writeLine('Verifica MD5 saltata: libreria non caricata.');

    await loader.writeFlash({
      fileArray: list.map((f) => ({ data: f.data.slice(), address: f.offset })),
      flashMode: 'keep',
      flashFreq: 'keep',
      flashSize: 'keep',
      eraseAll: erase,
      compress: true,
      reportProgress: (i, written, tot) => {
        const f = list[i];
        const p = (before[i] + (tot ? written / tot : 1) * f.data.length) / total;
        onProgress(p);
        onStatus(`Scrivo ${f.name} a ${hex(f.offset)} · ${Math.round(p * 100)}%`);
      },
      calculateMD5Hash: libs.md5 ? (img) => libs.md5.ArrayBuffer.hash(img.slice().buffer) : undefined,
    });

    onStatus('Riavvio la scheda…');
    await loader.after('hard_reset', conn.usbOtg);
    return { desc, chip };
  } finally {
    try { await transport.disconnect(); } catch { /* the board may have re-enumerated */ }
  }
}

export function explain(e, conn) {
  if (e instanceof FlashAbort) return e.message;
  const m = String(e?.message ?? e);
  if (/failed to connect|couldn't sync|timed? ?out/i.test(m)) {
    const tip = 'La scheda non risponde. Mettila in modalità BOOT (tieni BOOT, premi RESET, rilascia BOOT), spunta l\'opzione e riprova.';
    return conn?.nativeUsb ? tip + ' Se in BOOT compare come un altro dispositivo, tocca «Cambia» e sceglilo.' : tip;
  }
  if (/md5/i.test(m)) return 'Verifica fallita: la flash non corrisponde al file. Riprova, eventualmente con «Cancella tutta la flash».';
  if (/claim|disconnect|transfer|networkerror|not found|no device/i.test(m)) return 'Connessione USB persa o occupata. Scollega e ricollega la scheda, poi riprova.';
  return 'Errore: ' + m;
}
