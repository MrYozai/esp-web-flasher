// Flashing with esptool-js: connect, check chip and flash size against the files, write, verify, reset.
import { libs } from './libs.js';
import { checkAgainstChip, hex } from './chips.js';
import { connectLoader } from './detect.js';

export class FlashAbort extends Error {}

// Stages, in order: connect → erase (optional) → write → verify → reset.
export async function flash({ conn, files, erase, manual, baud, terminal, onStage, onStatus, onProgress, onInfo }) {
  onStage('connect');
  onStatus('Collegamento alla scheda…');
  const { loader, transport, info } = await connectLoader(conn, { manual, baud, terminal });
  try {
    onInfo(info);
    const problems = checkAgainstChip(files, info.chip);
    if (info.flashBytes) {
      for (const f of files) {
        if (f.offset + f.data.length > info.flashBytes) problems.push(`${f.name} finisce a ${hex(f.offset + f.data.length)}, oltre i ${info.flashSize} di flash della scheda.`);
      }
    }
    if (problems.length) {
      try { await loader.after('hard_reset', conn.usbOtg); } catch { /* leave it in the bootloader */ }
      throw new FlashAbort(problems.join(' ') + ' Non ho scritto nulla.');
    }

    const list = [...files].sort((a, b) => a.offset - b.offset);
    const total = list.reduce((s, f) => s + f.data.length, 0);
    const before = list.map((_, i) => list.slice(0, i).reduce((s, f) => s + f.data.length, 0));
    if (erase) { onStage('erase'); onStatus('Cancello tutta la flash… (può richiedere un po\')'); }
    if (!libs.md5) terminal.writeLine('Verifica MD5 saltata: libreria non caricata.');
    let t0 = 0;

    await loader.writeFlash({
      fileArray: list.map((f) => ({ data: f.data.slice(), address: f.offset })),
      flashMode: 'keep',
      flashFreq: 'keep',
      flashSize: 'keep',
      eraseAll: erase,
      compress: true,
      reportProgress: (i, written, tot) => {
        if (!t0) { t0 = performance.now(); onStage('write'); }
        const f = list[i];
        const done = before[i] + (tot ? written / tot : 1) * f.data.length;
        const p = done / total;
        const secs = (performance.now() - t0) / 1000;
        const speed = secs > 0.3 ? done / secs : 0;
        const eta = speed ? (total - done) / speed : null;
        onProgress({ p, speed, eta, file: f });
        onStatus(`Scrivo ${f.name} a ${hex(f.offset)}`);
        if (p >= 1) onStage('verify');
      },
      calculateMD5Hash: libs.md5 ? (img) => libs.md5.ArrayBuffer.hash(img.slice().buffer) : undefined,
    });

    onStage('reset');
    onStatus('Riavvio la scheda…');
    await loader.after('hard_reset', conn.usbOtg);
    return info;
  } finally {
    try { await transport.disconnect(); } catch { /* the board may have re-enumerated */ }
  }
}

export function explain(e, conn) {
  if (e instanceof FlashAbort) return e.message;
  const m = String(e?.message ?? e);
  if (/failed to connect|couldn't sync|timed? ?out/i.test(m)) {
    const tip = 'La scheda non risponde. Mettila in modalità BOOT (tieni BOOT, premi RESET, rilascia BOOT), attiva «Scheda già in modalità BOOT» e riprova.';
    return conn?.nativeUsb ? tip + ' Se in BOOT compare come un altro dispositivo, tocca «Cambia» e sceglilo.' : tip;
  }
  if (/md5/i.test(m)) return 'Verifica fallita: la flash non corrisponde al file. Riprova, eventualmente con «Cancella tutta la flash».';
  if (/claim|disconnect|transfer|networkerror|not found|no device/i.test(m)) return 'Connessione USB persa o occupata. Scollega e ricollega la scheda, poi riprova.';
  return 'Errore: ' + m;
}
