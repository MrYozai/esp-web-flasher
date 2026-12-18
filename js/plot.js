// Live plot of the numbers the board prints ("temp=23.4", "Z: 512", "1 2 3"), like a serial plotter.
const COLORS = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#60a5fa', '#fb7185', '#a3e635'];
const MAX_POINTS = 600;
const MAX_SERIES = 8;
const WINDOW_MS = 60000;

const fmt = (v) => {
  const a = Math.abs(v);
  if (a >= 1e4 || (a > 0 && a < 1e-2)) return v.toExponential(1);
  return Number.isInteger(v) ? String(v) : v.toFixed(a < 10 ? 2 : 1);
};

export class Plotter {
  constructor(canvas, legend) {
    this.canvas = canvas;
    this.legend = legend;
    this.series = new Map();
    this.paused = false;
    this.visible = false;
    this.queued = false;
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
    legend.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-series]');
      if (!chip) return;
      const s = this.series.get(chip.dataset.series);
      if (s) { s.hidden = !s.hidden; this.renderLegend(); this.draw(); }
    });
  }

  get count() { return this.series.size; }

  push(pairs) {
    if (this.paused || !pairs.length) return;
    const t = performance.now();
    let added = false;
    for (const [name, v] of pairs) {
      if (!Number.isFinite(v)) continue;
      let s = this.series.get(name);
      if (!s) {
        if (this.series.size >= MAX_SERIES) continue;
        s = { name, color: COLORS[this.series.size % COLORS.length], pts: [], hidden: false, last: v };
        this.series.set(name, s);
        added = true;
      }
      s.pts.push([t, v]);
      if (s.pts.length > MAX_POINTS) s.pts.shift();
      s.last = v;
    }
    if (added) this.renderLegend();
    else this.updateLegendValues();
    this.schedule();
  }

  clear() {
    this.series.clear();
    this.renderLegend();
    this.draw();
  }

  show(on) {
    this.visible = on;
    if (on) { this.renderLegend(); this.draw(); }
  }

  schedule() {
    if (!this.visible || this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.draw(); });
  }

  renderLegend() {
    const list = [...this.series.values()];
    this.legend.replaceChildren(...list.map((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'legend-chip' + (s.hidden ? ' off' : '');
      b.dataset.series = s.name;
      b.style.setProperty('--c', s.color);
      const name = document.createElement('span');
      name.textContent = s.name;
      const val = document.createElement('b');
      val.textContent = fmt(s.last);
      b.append(name, val);
      return b;
    }));
  }

  updateLegendValues() {
    for (const chip of this.legend.children) {
      const s = this.series.get(chip.dataset.series);
      if (s) chip.querySelector('b').textContent = fmt(s.last);
    }
  }

  draw() {
    if (!this.visible) return;
    const c = this.canvas, dpr = devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
    if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const shown = [...this.series.values()].filter((s) => !s.hidden && s.pts.length);
    const padL = 48, padR = 12, padT = 12, padB = 22;
    const pw = w - padL - padR, ph = h - padT - padB;
    g.font = '11px "JetBrains Mono", ui-monospace, monospace';

    if (!shown.length) {
      g.fillStyle = 'rgba(160,175,215,.55)';
      g.textAlign = 'center';
      g.fillText(this.series.size ? 'Tutte le serie sono nascoste' : 'In attesa di numeri dal monitor…', w / 2, h / 2);
      g.font = '11px "JetBrains Mono", ui-monospace, monospace';
      g.fillText(this.series.size ? '' : 'es. temp=23.4  oppure  12 34 56', w / 2, h / 2 + 18);
      return;
    }
    const now = performance.now();
    let tMin = Infinity, yMin = Infinity, yMax = -Infinity;
    for (const s of shown) for (const [t, v] of s.pts) {
      if (t < now - WINDOW_MS) continue;
      if (t < tMin) tMin = t;
      if (v < yMin) yMin = v;
      if (v > yMax) yMax = v;
    }
    if (!Number.isFinite(tMin)) return;
    const tMax = Math.max(now, tMin + 1000);
    if (yMin === yMax) { yMin -= 1; yMax += 1; }
    const pad = (yMax - yMin) * 0.1;
    yMin -= pad; yMax += pad;
    const X = (t) => padL + ((t - tMin) / (tMax - tMin)) * pw;
    const Y = (v) => padT + (1 - (v - yMin) / (yMax - yMin)) * ph;

    // grid
    g.strokeStyle = 'rgba(120,150,255,.10)';
    g.fillStyle = 'rgba(160,175,215,.6)';
    g.lineWidth = 1;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4, y = Math.round(Y(v)) + 0.5;
      g.beginPath(); g.moveTo(padL, y); g.lineTo(w - padR, y); g.stroke();
      g.fillText(fmt(v), padL - 6, y);
    }
    g.textAlign = 'center';
    g.textBaseline = 'top';
    const secs = (tMax - tMin) / 1000;
    for (let i = 0; i <= 4; i++) {
      const x = padL + (pw * i) / 4;
      g.fillText(`-${Math.round(secs * (1 - i / 4))}s`, x, h - padB + 6);
    }

    // lines with a soft glow
    g.lineJoin = 'round';
    g.lineCap = 'round';
    for (const s of shown) {
      const pts = s.pts.filter(([t]) => t >= tMin);
      if (!pts.length) continue;
      g.strokeStyle = s.color;
      g.shadowColor = s.color;
      g.shadowBlur = 8;
      g.lineWidth = 2;
      g.beginPath();
      pts.forEach(([t, v], i) => (i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v))));
      g.stroke();
      const [lt, lv] = pts[pts.length - 1];
      g.fillStyle = s.color;
      g.beginPath(); g.arc(X(lt), Y(lv), 3.5, 0, Math.PI * 2); g.fill();
      g.shadowBlur = 0;
    }
  }
}
