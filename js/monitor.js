// Serial monitor: reads the port, renders lines with ESP-IDF ANSI colours, reconnects by itself
// when the board resets, re-enumerates or wakes from deep sleep.
import { waitForPort } from './ports.js';

const MAX_LINES = 5000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
// Control characters except tab, newline, carriage return and ESC.
const CTRL = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
const ANSI = /\x1b\[([0-9;]*)([A-Za-z])/g;

export class Monitor {
  constructor({ out, onState }) {
    this.out = out;
    this.onState = onState;
    this.conn = null;
    this.baud = 115200;
    this.want = false;
    this.reopen = false;
    this.reader = null;
    this.loop = null;
    this.state = 'off';
    this.timestamps = false;
    this.autoscroll = true;
    this.fg = '';
    this.bold = false;
    this.line = null;
    this.pending = '';
    this.queued = false;
    this.dec = new TextDecoder();
  }

  get running() { return this.want; }

  setState(state, detail = '') {
    this.state = state;
    this.onState?.(state, detail, this.conn);
  }

  async start(conn, baud) {
    if (this.want) await this.stop();
    this.conn = conn;
    this.baud = baud;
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
    this.baud = baud;
    if (!this.want) return;
    this.reopen = true;
    try { await this.reader?.cancel(); } catch { /* ignore */ }
  }

  async run() {
    let failures = 0, wasLost = false;
    while (this.want) {
      const port = this.conn.port;
      let lost = null, opened = false;
      try {
        await port.open({ baudRate: this.baud });
        opened = true;
        failures = 0;
        // Idle lines: the board runs normally (no reset, no download mode).
        try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not all ports support it */ }
        if (wasLost) { this.note('— scheda ricollegata —'); wasLost = false; }
        this.setState('on');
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
      if (this.reopen) { this.reopen = false; continue; }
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

  async reset() {
    if (this.state !== 'on') return;
    const port = this.conn.port;
    await port.setSignals({ dataTerminalReady: false, requestToSend: true });
    await sleep(120);
    await port.setSignals({ requestToSend: false });
    this.note('— reset —');
  }

  async send(text) {
    if (this.state !== 'on') throw new Error('Monitor non collegato');
    const writer = this.conn.port.writable.getWriter();
    try { await writer.write(new TextEncoder().encode(text)); } finally { writer.releaseLock(); }
  }

  // ---------- rendering ----------
  feed(bytes) {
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
      else if (!isLast && !this.line) this.line = this.newLine(); // blank line
      if (!isLast) this.line = null;
    });
    while (this.out.childElementCount > MAX_LINES) this.out.firstElementChild.remove();
    if (stick) this.out.scrollTop = this.out.scrollHeight;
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
    const cls = [this.fg, this.bold ? 'b' : ''].filter(Boolean).join(' ');
    const lastChild = this.line.lastChild;
    if (lastChild && lastChild.className === cls && lastChild.nodeName === 'SPAN' && lastChild.className !== 'ts') {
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
    const div = this.newLine(cls);
    div.append(text);
    this.line = null;
    if (this.autoscroll) this.out.scrollTop = this.out.scrollHeight;
  }

  clear() {
    this.out.textContent = '';
    this.line = null;
  }

  text() {
    return [...this.out.children].map((d) => (this.timestamps ? d.textContent : d.textContent.replace(/^\S+ /, ''))).join('\n');
  }
}
