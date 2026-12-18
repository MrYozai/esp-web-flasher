// UI wiring: device choice, firmware list, flashing and the serial monitor.
import { libs, libsReady } from './libs.js';
import { analyze, KIND_LABEL, checkFiles, parseAddr, hex, size } from './chips.js';
import { pickApi, requestPort, findAgain, waitForPort, platformReady, getAndroidMajor, isAndroid } from './ports.js';
import { flash, explain } from './flasher.js';
import { Monitor } from './monitor.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
class UserMsg extends Error {}
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// ---------- settings remembered on this device ----------
const store = {
  get(k, d) { try { return localStorage.getItem('ewf.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ewf.' + k, v); } catch { /* private mode */ } },
};
for (const id of ['api', 'baud', 'monBaud', 'eol']) {
  const v = store.get(id, null);
  if (v !== null && [...$(id).options].some((o) => o.value === v)) $(id).value = v;
  $(id).addEventListener('change', () => store.set(id, $(id).value));
}
for (const id of ['thenMonitor', 'monTs', 'monScroll', 'showAll']) {
  const v = store.get(id, null);
  if (v !== null) $(id).checked = v === '1';
  $(id).addEventListener('change', () => store.set(id, $(id).checked ? '1' : '0'));
}

// ---------- state ----------
let files = [];
let nextId = 1;
let busy = false;
let conn = null;
let chipDesc = '';

// ---------- toast ----------
let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}

// ---------- support pill ----------
const apiName = (api) => (api === 'webusb' ? 'WebUSB' : 'Web Serial' + (isAndroid && getAndroidMajor() ? ` · Android ${getAndroidMajor()}` : ''));
function showSupport() {
  const el = $('support');
  const api = pickApi($('api').value);
  let text, cls = '';
  if (!window.isSecureContext) { text = 'Apri la pagina in HTTPS'; cls = 'err'; }
  else if (!api) { text = 'Browser senza accesso USB: apri in Chrome'; cls = 'err'; }
  else if (!libs.done) text = 'Carico le librerie…';
  else if (!libsOk(api)) { text = 'Librerie non caricate: controlla la connessione'; cls = 'err'; }
  else { text = 'Pronto · ' + apiName(api); cls = 'ok'; }
  el.textContent = text;
  el.className = 'status-line ' + cls;
}
const libsOk = (api) => !!libs.esptool && (api !== 'webusb' || !!libs.polyfill);
libsReady.then(() => {
  showSupport();
  if (libs.error) log('Errore caricamento esptool-js: ' + (libs.error.message ?? libs.error));
});
platformReady.then(showSupport);
$('api').addEventListener('change', () => { conn = null; showDevice(); showSupport(); });
showSupport();

// ---------- tabs ----------
const TABS = ['flash', 'monitor', 'more'];
function showTab(name) {
  for (const t of TABS) {
    $('tab-' + t).setAttribute('aria-selected', String(t === name));
    $('panel-' + t).hidden = t !== name;
  }
  store.set('tab', name);
}
$('tab-flash').addEventListener('click', () => showTab('flash'));
$('tab-monitor').addEventListener('click', () => showTab('monitor'));
$('tab-more').addEventListener('click', () => showTab('more'));
showTab(TABS.includes(store.get('tab', 'flash')) ? store.get('tab', 'flash') : 'flash');

// ---------- device ----------
function showDevice() {
  $('devName').textContent = conn ? conn.name : 'Nessun dispositivo';
  $('devMeta').textContent = conn ? conn.meta + (chipDesc ? ' · ' + chipDesc : '') : 'collega la scheda e tocca «Scegli»';
  $('pickDevLabel').textContent = conn ? 'Cambia' : 'Scegli';
}

// Opens the browser's device chooser. Call it straight from a tap, before any other await.
async function choose() {
  const api = pickApi($('api').value);
  if (!api) throw new UserMsg('Questo browser non può usare la USB. Apri la pagina in Chrome.');
  if (!libsOk(api)) throw new UserMsg(libs.done ? 'Librerie non caricate: serve internet al primo avvio.' : 'Librerie ancora in caricamento, riprova tra un attimo.');
  try {
    conn = await requestPort(api, { all: $('showAll').checked });
  } catch (e) {
    if (e?.name === 'NotFoundError') throw new UserMsg('Nessun dispositivo scelto.');
    throw new UserMsg(e instanceof Error && /FTDI/.test(e.message) ? e.message : 'Accesso USB non riuscito: ' + (e?.message ?? e));
  }
  chipDesc = '';
  showDevice();
  return conn;
}

$('pickDev').addEventListener('click', async () => {
  if (busy) return;
  const wasMonitoring = monitor.running;
  try {
    await choose();
  } catch (e) {
    toast(e.message);
    return;
  }
  if (wasMonitoring) { await monitor.stop(); startMonitor(conn); }
});

// ---------- flash log & status ----------
const logEl = $('log');
function log(s = '', newline = true) {
  logEl.append(String(s) + (newline ? '\n' : ''));
  logEl.scrollTop = logEl.scrollHeight;
  const lines = logEl.textContent.trimEnd().split('\n');
  $('last').textContent = lines[lines.length - 1] ?? '';
}
const terminal = { clean() { logEl.textContent = ''; $('last').textContent = ''; }, writeLine: (s) => log(s), write: (s) => log(s, false) };
function status(text, kind = '') { const el = $('status'); el.textContent = text; el.className = kind; }
function bar(p, done = false) { const b = $('bar'); b.style.width = Math.max(0, Math.min(1, p)) * 100 + '%'; b.classList.toggle('done', done); }
async function copy(text, btn) {
  const el = btn.querySelector('.lbl') ?? btn;
  const label = el.textContent;
  try { await navigator.clipboard.writeText(text); el.textContent = 'Copiato'; } catch { el.textContent = 'Non riuscito'; }
  setTimeout(() => { el.textContent = label; }, 1500);
}
$('copyLog').addEventListener('click', () => copy(logEl.textContent, $('copyLog')));

// ---------- firmware list ----------
// Quick picks for the common addresses; 0x2000 (C5/P4 bootloader) and 0xE000 (boot_app0) are detected or typed.
const PRESETS = [0x0, 0x1000, 0x8000, 0x10000];

async function addFiles(list) {
  for (const f of list) {
    const data = new Uint8Array(await f.arrayBuffer());
    if (!data.length) { toast(f.name + ' è vuoto.'); continue; }
    files.push({ id: nextId++, name: f.name, data, ...analyze(f.name, data) });
  }
  render();
  if (files.length) status('Controlla chip e indirizzi, poi tocca «Collega e flasha».');
}

function render() {
  $('list').innerHTML = files.map((f) => {
    const bad = !!f.chip?.unknown;
    const chip = f.chip ? `<span class="tag${bad ? ' bad' : ''}">${esc(f.chip.name)}</span>` : '';
    const presets = PRESETS.map((a) => `<button type="button" data-set="${f.id}" data-addr="${a}" aria-pressed="${a === f.offset}">${icon('check')}${hex(a)}</button>`).join('');
    return `<li class="file">
      <span class="avatar${bad ? ' bad' : ''}">${icon('memory')}</span>
      <div><strong class="fname">${esc(f.name)}</strong><span class="fmeta">${size(f.data.length)} · ${esc(KIND_LABEL[f.kind])} ${chip}</span></div>
      <button type="button" class="icon-btn x" data-del="${f.id}" aria-label="Rimuovi ${esc(f.name)}" title="Rimuovi">${icon('delete')}</button>
      <div class="file-addr">
        <div class="field"><input id="off-${f.id}" data-id="${f.id}" value="${hex(f.offset)}" placeholder=" " autocomplete="off" autocapitalize="off" spellcheck="false"><label for="off-${f.id}">Indirizzo</label></div>
        <div class="seg" role="group" aria-label="Indirizzi comuni">${presets}</div>
      </div>
    </li>`;
  }).join('');
  $('empty').hidden = files.length > 0;
  $('pickBtn').lastChild.textContent = files.length ? 'Aggiungi file' : 'Scegli file .bin';
  const total = files.reduce((s, f) => s + f.data.length, 0);
  const chips = [...new Set(files.filter((f) => f.chip).map((f) => f.chip.name))];
  $('fsum').textContent = files.length ? [`${files.length} file`, size(total), ...chips].join(' · ') : '';
  check();
}

function check() {
  const { msgs, block } = checkFiles(files);
  for (const f of files) {
    const valid = Number.isFinite(f.offset) && f.offset % 0x1000 === 0;
    $('off-' + f.id)?.classList.toggle('invalid', !valid);
    for (const b of document.querySelectorAll(`[data-set="${f.id}"]`)) b.setAttribute('aria-pressed', String(Number(b.dataset.addr) === f.offset));
  }
  $('issues').innerHTML = msgs.map((m) => `<li class="${m.level}">${icon(m.level === 'err' ? 'error' : 'warning')}<span>${esc(m.text)}</span></li>`).join('');
  $('go').disabled = busy || !files.length || block;
  return { block };
}

$('pick').addEventListener('change', async (e) => { await addFiles([...e.target.files]); e.target.value = ''; });
$('list').addEventListener('input', (e) => {
  const f = files.find((x) => x.id === Number(e.target.dataset.id));
  if (f) { f.offset = parseAddr(e.target.value); check(); }
});
$('list').addEventListener('click', (e) => {
  if (busy) return;
  const del = e.target.closest('[data-del]');
  if (del) { files = files.filter((f) => f.id !== Number(del.dataset.del)); render(); return; }
  const set = e.target.closest('[data-set]');
  if (set) {
    const f = files.find((x) => x.id === Number(set.dataset.set));
    f.offset = Number(set.dataset.addr);
    $('off-' + f.id).value = hex(f.offset);
    check();
  }
});
const filesPanel = $('filesPanel');
filesPanel.addEventListener('dragover', (e) => { e.preventDefault(); filesPanel.classList.add('drop'); });
filesPanel.addEventListener('dragleave', () => filesPanel.classList.remove('drop'));
filesPanel.addEventListener('drop', (e) => { e.preventDefault(); filesPanel.classList.remove('drop'); if (!busy) addFiles([...e.dataTransfer.files]); });

function setBusy(on) {
  busy = on;
  $('pick').disabled = on;
  $('pickBtn').setAttribute('aria-disabled', String(on));
  for (const el of document.querySelectorAll('#list input, #list button, #erase, #manual, #baud, #api, #showAll, #pickDev, #monConnect')) el.disabled = on;
  $('goLabel').textContent = on ? 'Flash in corso…' : 'Collega e flasha';
  check();
  keepAwake();
}

// ---------- screen wake lock (flashing, monitoring) ----------
let wake = null;
async function keepAwake() {
  const need = busy || monitor?.state === 'on' || monitor?.state === 'wait';
  try {
    if (need && !wake && navigator.wakeLock && document.visibilityState === 'visible') {
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } else if (!need && wake) {
      await wake.release();
      wake = null;
    }
  } catch { /* optional */ }
}
document.addEventListener('visibilitychange', keepAwake);

// ---------- flashing ----------
$('go').addEventListener('click', async () => {
  if (busy || !files.length || check().block) return;
  let c = conn;
  if (!c) {
    try { c = await choose(); } catch (e) { status(e.message, 'err'); return; }
  }
  setBusy(true);
  terminal.clean();
  bar(0);
  const t0 = performance.now();
  try {
    if (monitor.running) await monitor.stop();
    // The board may have re-enumerated since it was picked (BOOT pressed, unplugged…).
    const fresh = await findAgain(c).catch(() => null);
    if (!fresh) throw new UserMsg('Non trovo più la scheda. Ricollegala e tocca «Cambia» per sceglierla di nuovo.');
    conn = c = fresh;
    const res = await flash({
      conn: c,
      files,
      erase: $('erase').checked,
      manual: $('manual').checked,
      baud: Number($('baud').value),
      terminal,
      onStatus: (t) => status(t),
      onProgress: (p) => bar(p),
      onChip: (desc, chip) => { chipDesc = chip?.name ?? desc; showDevice(); },
    });
    bar(1, true);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    status(`Fatto in ${secs} s: ${res.chip?.name ?? 'la scheda'} è ripartito con il nuovo firmware.`, 'ok');
    log(`Completato in ${secs} s.`);
    if ($('thenMonitor').checked) {
      showTab('monitor');
      monitor.note('— dopo il flash —');
      const again = await waitForPort(c, { timeout: 8000 });
      if (again) { conn = again; startMonitor(again); }
      else setMonState('La scheda non è ricomparsa: premi RESET e tocca «Collega».', 'warn');
    }
  } catch (e) {
    console.error(e);
    log('Errore: ' + (e?.message ?? e));
    status(e instanceof UserMsg ? e.message : explain(e, c), 'err');
    if (!(e instanceof UserMsg)) $('logbox').open = true;
  } finally {
    setBusy(false);
  }
});

// ---------- monitor ----------
const term = $('term');
const monitor = new Monitor({ out: term, onState: onMonState });
monitor.timestamps = $('monTs').checked;
monitor.autoscroll = $('monScroll').checked;
term.classList.toggle('show-ts', monitor.timestamps);

function setMonState(text, kind = '') { const el = $('monState'); el.textContent = text; el.className = 'mstate ' + kind; }
function onMonState(state, _detail, c) {
  const on = state === 'on';
  $('monConnectLabel').textContent = state === 'off' ? 'Collega' : 'Scollega';
  $('monConnectIcon').setAttribute('href', state === 'off' ? '#i-link' : '#i-unlink');
  $('monConnect').classList.toggle('filled', state === 'off');
  $('monConnect').classList.toggle('tonal', state !== 'off');
  $('monReset').disabled = !on;
  $('sendText').disabled = !on;
  $('sendBtn').disabled = !on;
  $('monDot').hidden = state === 'off';
  if (on) { conn = c; showDevice(); setMonState(`Collegato · ${c.name} · ${c.nativeUsb ? 'USB nativa' : monitor.baud + ' baud'}`, 'ok'); }
  else if (state === 'wait') setMonState('In attesa della scheda: reset, deep sleep o cavo scollegato…', 'warn');
  else setMonState('Scollegato.');
  keepAwake();
}

function startMonitor(c) {
  monitor.start(c, Number($('monBaud').value));
}

$('monConnect').addEventListener('click', async () => {
  if (busy) return;
  if (monitor.running) { await monitor.stop(); return; }
  let c = conn;
  if (!c) {
    try { c = await choose(); } catch (e) { setMonState(e.message, 'err'); return; }
  }
  const fresh = await findAgain(c).catch(() => null);
  startMonitor(fresh ?? c);
});
$('monBaud').addEventListener('change', () => monitor.setBaud(Number($('monBaud').value)));
$('monReset').addEventListener('click', () => monitor.reset().catch((e) => toast('Reset non riuscito: ' + e.message)));
$('monClear').addEventListener('click', () => monitor.clear());
$('monTs').addEventListener('change', () => { monitor.timestamps = $('monTs').checked; term.classList.toggle('show-ts', monitor.timestamps); });
$('monScroll').addEventListener('change', () => { monitor.autoscroll = $('monScroll').checked; if (monitor.autoscroll) term.scrollTop = term.scrollHeight; });
$('monCopy').addEventListener('click', () => copy(monitor.text(), $('monCopy')));
$('monSave').addEventListener('click', () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = `monitor-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.txt`;
  const url = URL.createObjectURL(new Blob([monitor.text() + '\n'], { type: 'text/plain' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});
const EOL = { lf: '\n', crlf: '\r\n', cr: '\r', none: '' };
$('sendForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('sendText').value;
  try {
    await monitor.send(text + EOL[$('eol').value]);
    monitor.note('> ' + text, 'tx');
    $('sendText').value = '';
  } catch (err) {
    toast('Invio non riuscito: ' + (err?.message ?? err));
  }
});

// ---------- Material touches: ripple, app bar on scroll ----------
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.btn, .icon-btn, .chip, .seg button, .nav-ind, details.card > summary');
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true' || reduceMotion.matches) return;
  const r = el.getBoundingClientRect();
  const d = Math.hypot(r.width, r.height) * 2;
  const dot = document.createElement('span');
  dot.className = 'ripple';
  dot.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
  el.append(dot);
  dot.addEventListener('animationend', () => dot.remove());
});
const appbar = document.querySelector('.appbar');
addEventListener('scroll', () => appbar.classList.toggle('scrolled', scrollY > 4), { passive: true });

// ---------- offline / install ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // When a new version takes over, reload once, but never in the middle of a flash or a monitor session.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (!busy && !monitor.running) location.reload();
    else toast('Nuova versione disponibile: ricarica la pagina quando hai finito.');
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
