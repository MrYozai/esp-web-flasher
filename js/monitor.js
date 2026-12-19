// Serial monitor: reads the port, renders lines with ESP-IDF ANSI colours, finds the baud rate by itself
// and reconnects when the board resets, re-enumerates or wakes from deep sleep.
import { waitForPort } from './ports.js';
import { textScore } from './logparse.js';

const MAX_LINES = 5000;
const BAUDS = [115200, 74880, 9600, 57600, 230400, 460800, 921600, 19200, 38400, 1500000, 2000000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
// Control characters except tab, newline, carriage return and ESC.
const CTRL = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
const ANSI = /\x1b\[([0-9;]*)([A-Za-z])/g;

// Reads whatever arrives for `ms` milliseconds. `after` drops bytes received before that many ms.
async function listen(port, ms, after = 0) {
  const reader = port.readable.getReader();
  const chunks = [];
  const t0 = performance.now();
  const timer = setTimeout(() => reader.cancel().catch(() => {}), ms);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value?.length && performance.now() - t0 >= after) chunks.push(value);
    }
  } catch { /* cancelled or lost */ } finally {
    clearTimeout(timer);
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

async function pulseReset(port) {
  await port.setSignals({ dataTerminalReady: false, requestToSend: true });
  await sleep(100);
  await port.setSignals({ requestToSend: false });
}

export class Monitor {
  constructor({ out, onState, onLine, onBaud }) {
    this.out = out;
    this.onState = onState;
    this.onLine = onLine;
    this.onBaud = onBaud;
    this.conn = null;
    this.baud = 115200;
    this.auto = false;
    this.want = false;
    this.reopen = false;
    this.reader = null;
    this.loop = null;
    this.state = 'off';
    this.autoscroll = true;
    this.fg = '';
    this.bold = false;
    this.line = null;
    this.cur = '';
    this.pending = '';
    this.queued = false;
    this.dec = new TextDecoder();
    this.good = 0;
    this.total = 0;
    this.kick = 0;      // resets left to show the boot log of a silent board
    this.heard = false; // bytes received since the port was opened
    this.openId = 0;
    this.refresh = false;
  }

  get running() { return this.want; }
  // Share of recent bytes that look like text (1 = clean).
  get quality() { return this.total > 0 ? this.good / this.total : 1; }
  get sampled() { return this.total; }

  setState(state, detail = '') {
    this.state = state;
    this.onState?.(state, detail, this.conn);
  }

  // baud: a number, or 'auto' to find it.
  // kick: just after a flash. The board has booted before the port opened, and Espressif's USB drops what
  // it prints while nobody reads: if nothing arrives, reset it while we listen so its boot log shows up.
  async start(conn, baud, { kick = false } = {}) {
    if (this.want) await this.stop();
    this.conn = conn;
    this.kick = kick ? 2 : 0;
    this.auto = baud === 'auto';
    this.baud = this.auto ? 115200 : baud;
    this.want = true;
    this.loop = this.run();
  }

  async stop() {
    this.want = false;
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    await this.loop;
    this.loop = null;
  }

  async setBaud(baud) {
    this.auto = baud === 'auto';
    if (!this.auto) this.baud = baud;
    if (!this.want) return;
    this.reopen = true;
    this.redetect = this.auto;
    try { await this.reader?.cancel(); } catch { /* ignore */ }
  }

  // Finds the baud rate: first listens at each speed, then, if the board is silent, resets it and listens again.
  async detectBaud() {
    const port = this.conn.port;
    if (this.conn.nativeUsb) return { baud: 115200, native: true };
    let best = null;
    const tryAt = async (baud, reset) => {
      this.setState('baud', String(baud));
      await port.open({ baudRate: baud });
      try {
        try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* optional */ }
        if (reset) { try { await pulseReset(port); } catch { /* no reset line */ } }
        // After a reset, skip the ROM banner (printed at 115200 or 74880 whatever the app uses).
        const bytes = await listen(port, reset ? 1800 : 650, reset ? 350 : 0);
        const s = textScore(bytes);
        if (!best || s.n >= 8 && s.value > best.value) best = { baud, ...s };
        return s.n >= 24 && s.value >= 0.95 && s.letters >= 6;
      } finally {
        try { await port.close(); } catch { /* ignore */ }
      }
    };
    for (const b of BAUDS) { if (!this.want) return null; if (await tryAt(b, false)) return { baud: b }; }
    const silent = !best || best.n < 8;
    if (silent) {
      for (const b of BAUDS) { if (!this.want) return null; if (await tryAt(b, true)) return { baud: b, reset: true }; }
    }
    if (best && best.n >= 8 && best.value >= 0.8) return { baud: best.baud, unsure: true };
    return { baud: 115200, silent: true };
  }

  async run() {
    let failures = 0, wasLost = false;
    this.redetect = this.auto;
    while (this.want) {
      if (this.redetect) {
        this.redetect = false;
        try {
          const r = await this.detectBaud();
          if (!this.want) break;
          if (r) { this.baud = r.baud; this.onBaud?.(r); }
        } catch (e) {
          this.note(`— rilevamento velocità non riuscito (${e.message ?? e}) —`);
        }
      }
      const port = this.conn.port;
      let lost = null, opened = false;
      try {
        await port.open({ baudRate: this.baud });
        opened = true;
        failures = 0;
        // Idle lines: the board runs normally (no reset, no download mode).
        try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not all ports support it */ }
        if (wasLost) { this.note('— scheda ricollegata —'); wasLost = false; }
        this.good = 0; this.total = 0;
        this.heard = false;
        this.setState('on');
        if (this.kick > 0) this.watchSilence(port);
        this.reader = port.readable.getReader();
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value?.length) this.feed(value);
        }
      } catch (e) {
        lost = e;
      } finally {
        try { this.reader?.releaseLock(); } catch { /* ignore */ }
        this.reader = null;
        try { await port.close(); } catch { /* ignore */ }
      }
      if (!this.want) break;
      if (this.reopen) {
        this.reopen = false;
        if (this.refresh) {
          this.refresh = false;
          const again = await waitForPort(this.conn, { timeout: 4000, fresh: true, grace: 1500, cancelled: () => !this.want });
          if (again) this.conn = again;
        }
        continue;
      }
      const why = lost ? ` (${lost.message ?? lost})` : '';
      if (opened) { this.note('— collegamento perso' + why + ', attendo la scheda —'); wasLost = true; }
      else if (failures++ === 0) this.note('— impossibile aprire la porta' + why + ', riprovo —');
      this.setState('wait');
      await sleep(opened ? 300 : 1500);
      const again = await waitForPort(this.conn, { timeout: 0, interval: 700, cancelled: () => !this.want });
      if (!again) break;
      this.conn = again;
    }
    this.flush();
    this.setState('off');
  }

  // Silent board after a flash: first a reset while listening (shows the boot log); if still nothing,
  // reopen the port (the handle may predate a re-enumeration) and reset once more.
  watchSilence(port) {
    const id = ++this.openId;
    const silent = () => this.openId === id && this.want && !this.heard && this.state === 'on';
    setTimeout(async () => {
      if (!silent() || this.kick <= 0) return;
      this.kick--;
      this.note('— nessun dato: riavvio la scheda per mostrare il boot —');
      try { await pulseReset(port); } catch { /* stale handle: the reopen below fixes it */ }
      setTimeout(() => {
        if (!silent() || this.kick <= 0) return;
        this.note('— ancora niente: riapro la porta —');
        this.reopen = true;
        this.refresh = true;
        this.reader?.cancel().catch(() => {});
      }, 2500);
    }, 1200);
  }

  async reset() {
    if (this.state !== 'on') return;
    await pulseReset(this.conn.port);
    this.note('— reset —');
  }

  async send(text) {
    if (this.state !== 'on') throw new Error('Monitor non collegato');
    const writer = this.conn.port.writable.getWriter();
    try { await writer.write(new TextEncoder().encode(text)); } finally { writer.releaseLock(); }
  }

  // ---------- rendering ----------
  feed(bytes) {
    if (!this.heard) { this.heard = true; this.kick = 0; }
    // Rolling text quality, decayed so it follows the current baud.
    const s = textScore(bytes);
    const keep = this.total > 2048 ? 0.5 : 1;
    this.good = this.good * keep + s.value * s.n;
    this.total = this.total * keep + s.n;
    this.pending += this.dec.decode(bytes, { stream: true });
    if (!this.queued) {
      this.queued = true;
      requestAnimationFrame(() => this.flush());
    }
  }

  flush() {
    this.queued = false;
    let text = this.pending;
    // Hold back an escape sequence cut in half by a USB packet boundary.
    const cut = text.match(/\x1b(\[[0-9;]*)?$/);
    this.pending = cut ? cut[0] : '';
    if (cut) text = text.slice(0, -cut[0].length);
    if (!text) return;
    const stick = this.autoscroll;
    const parts = text.replace(CTRL, '').split('\n');
    parts.forEach((part, i) => {
      const isLast = i === parts.length - 1;
      const t = part.replace(/\r/g, '');
      if (t) this.write(t);
      else if (!isLast && !this.line) this.line = this.newLine();
      if (!isLast) this.endLine();
    });
    while (this.out.childElementCount > MAX_LINES) this.out.firstElementChild.remove();
    if (stick) this.out.scrollTop = this.out.scrollHeight;
  }

  endLine() {
    if (this.line) this.onLine?.(this.cur, this.line);
    this.line = null;
    this.cur = '';
  }

  newLine(cls = '') {
    const div = document.createElement('div');
    div.className = 'ln' + (cls ? ' ' + cls : '');
    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = clock() + ' ';
    div.append(ts);
    this.out.append(div);
    return div;
  }

  write(s) {
    if (!this.line) this.line = this.newLine();
    let last = 0, m;
    ANSI.lastIndex = 0;
    while ((m = ANSI.exec(s))) {
      if (m.index > last) this.span(s.slice(last, m.index));
      if (m[2] === 'm') this.sgr(m[1]);
      last = ANSI.lastIndex;
    }
    if (last < s.length) this.span(s.slice(last));
  }

  span(t) {
    this.cur += t;
    const cls = [this.fg, this.bold ? 'b' : ''].filter(Boolean).join(' ');
    const lastChild = this.line.lastChild;
    if (lastChild && lastChild.nodeName === 'SPAN' && lastChild.className === cls && cls !== 'ts') {
      lastChild.textContent += t;
      return;
    }
    const el = document.createElement('span');
    el.className = cls;
    el.textContent = t;
    this.line.append(el);
  }

  sgr(params) {
    for (const p of (params || '0').split(';').map(Number)) {
      if (p === 0) { this.fg = ''; this.bold = false; }
      else if (p === 1) this.bold = true;
      else if (p === 22) this.bold = false;
      else if (p === 39) this.fg = '';
      else if ((p >= 30 && p <= 37) || (p >= 90 && p <= 97)) this.fg = 'a' + p;
    }
  }

  // A line of our own (state changes, echoed commands), outside the board's output.
  note(text, cls = 'sys') {
    this.flush();
    if (this.line) this.endLine();
    const div = this.newLine(cls);
    div.append(text);
    if (this.autoscroll) this.out.scrollTop = this.out.scrollHeight;
  }

  clear() {
    this.out.textContent = '';
    this.line = null;
    this.cur = '';
  }

  text() {
    return [...this.out.children].map((d) => (this.out.classList.contains('show-ts') ? d.textContent : d.textContent.replace(/^\S+ /, ''))).join('\n');
  }
}
