// UI wiring: the board HUD, firmware list, flashing, the smart serial monitor and settings.
import { libs, libsReady } from './libs.js';
import { analyze, KIND_LABEL, checkFiles, parseAddr, hex, size } from './chips.js';
import { pickApi, requestPort, findAgain, waitForPort, platformReady, getAndroidMajor, getChromeMajor, isAndroid, grantedBoards, connFromEvent, sameBoard } from './ports.js';
import { flash, explain } from './flasher.js';
import { probe, autoFlashBaud, guessBoard, chipShort, BRIDGE_NAME } from './detect.js';
import { Monitor } from './monitor.js';
import { Plotter } from './plot.js';
import { levelOf, crashOf, resetOf, valuesOf } from './logparse.js';
import { saveLast, loadLast, clearLast } from './history.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
class UserMsg extends Error {}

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
for (const id of ['thenMonitor', 'monTs', 'monScroll', 'showAll', 'autoProbe', 'haptics']) {
  const v = store.get(id, null);
  if (v !== null) $(id).checked = v === '1';
  $(id).addEventListener('change', () => store.set(id, $(id).checked ? '1' : '0'));
}

// ---------- state ----------
let files = [];
let nextId = 1;
let busy = false;      // flashing
let probing = false;   // reading the board
let conn = null;       // chosen USB device
let board = null;      // what the bootloader told us

// ---------- small effects ----------
let toastTimer;
function toast(text, action = null) {
  const t = $('toast');
  t.replaceChildren(Object.assign(document.createElement('span'), { textContent: text }));
  if (action) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: action.label });
    b.addEventListener('click', () => { t.hidden = true; action.run(); });
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, action ? 9000 : 4500);
}
const haptic = (pattern) => {
  // Chrome refuses vibration before the first tap on the page.
  if (!$('haptics').checked || navigator.userActivation?.hasBeenActive === false) return;
  try { navigator.vibrate?.(pattern); } catch { /* ignore */ }
};
const GLYPHS = 'ABCDEFX0123456789#%&*+=<>/';
// Text that "decodes" into place.
function scramble(el, text) {
  if (el._text === text) return;
  el._text = text;
  cancelAnimationFrame(el._raf);
  if (reduceMotion.matches || !text) { el.textContent = text; return; }
  const t0 = performance.now(), dur = 420;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), n = Math.floor(text.length * k);
    el.textContent = text.slice(0, n) + [...text.slice(n)].map((c) => (c === ' ' ? ' ' : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join('');
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

// ---------- support line ----------
const apiName = (api) => (api === 'webusb' ? 'WebUSB' : 'Web Serial') + (isAndroid && getAndroidMajor() ? ` · Android ${getAndroidMajor()} · Chrome ${getChromeMajor() ?? '?'}` : '');
const libsOk = (api) => !!libs.esptool && (api !== 'webusb' || !!libs.polyfill);
function showSupport() {
  const el = $('support');
  const api = pickApi($('api').value);
  let text, cls = '';
  if (!window.isSecureContext) { text = 'serve HTTPS'; cls = 'err'; }
  else if (!api) { text = 'browser senza USB · apri in Chrome'; cls = 'err'; }
  else if (!libs.done) text = 'carico le librerie…';
  else if (!libsOk(api)) { text = 'librerie non caricate · controlla la rete'; cls = 'err'; }
  else { text = 'pronto · ' + apiName(api); cls = 'ok'; }
  el.textContent = text;
  el.className = 'status-line ' + cls;
}
$('api').addEventListener('change', () => { conn = null; board = null; showDevice(); showSupport(); watchPlug(); });
showSupport();

// ---------- tabs ----------
const TABS = ['flash', 'monitor', 'more'];
function showTab(name) {
  for (const t of TABS) {
    $('tab-' + t).setAttribute('aria-selected', String(t === name));
    $('panel-' + t).hidden = t !== name;
  }
  store.set('tab', name);
  // Full HUD on Flash; a slim device bar elsewhere, so the monitor gets the screen.
  $('hud').classList.toggle('compact', name !== 'flash');
  if (name === 'monitor') plotter.show(!$('plotWrap').hidden);
}
for (const t of TABS) $('tab-' + t).addEventListener('click', () => showTab(t));

// ---------- HUD ----------
const hud = $('hud');
function setHud(state) { hud.dataset.state = state; }
function setRing(p) { $('chipRing').style.strokeDashoffset = String(100 - Math.max(0, Math.min(1, p)) * 100); }

function showDevice() {
  const chip = board?.chip;
  if (!conn) {
    setHud('idle'); setRing(0);
    $('hudEyebrow').textContent = 'Nessuna scheda';
    $('devName').textContent = 'Collega una scheda ESP';
    $('devGuess').textContent = 'via USB, poi tocca «Scegli». La riconosco da sola.';
    $('devMeta').textContent = '';
    $('stats').hidden = true;
    $('chipSub').textContent = 'ESP';
    $('chipLabel').textContent = '--';
    $('pickDevLabel').textContent = 'Scegli';
    $('probeBtn').disabled = true;
  } else {
    if (!busy && !probing) setHud('ready');
    $('hudEyebrow').textContent = chip ? 'Scheda riconosciuta' : 'Scheda collegata';
    $('devMeta').textContent = conn.meta;
    $('pickDevLabel').textContent = 'Cambia';
    $('probeBtn').disabled = busy || probing;
    if (chip) {
      scramble($('devName'), guessBoard(conn, chip));
      $('devGuess').textContent = `${board.desc ?? chip.name}`;
      $('chipSub').textContent = chip.name.startsWith('ESP32-') ? 'ESP32' : 'ESP';
      scramble($('chipLabel'), chipShort(chip));
      $('stChip').textContent = /revision (v[\d.]+)/i.exec(board.desc ?? '')?.[1] ?? '—';
      $('stFlash').textContent = board.flashSize ?? '—';
      $('stXtal').textContent = board.crystal ? `${board.crystal} MHz` : '—';
      $('stUsb').textContent = BRIDGE_NAME(conn);
      $('stMac').textContent = board.mac ?? '—';
      $('stFeat').textContent = board.features.length ? board.features.join(' · ') : '—';
      $('stats').hidden = false;
      if (!busy) setRing(1);
    } else {
      scramble($('devName'), conn.name);
      $('devGuess').textContent = $('autoProbe').checked ? 'Tocca «Riconosci» per leggere chip e flash.' : BRIDGE_NAME(conn);
      $('chipSub').textContent = 'ESP';
      $('chipLabel').textContent = '??';
      $('stats').hidden = true;
      if (!busy) setRing(0);
    }
  }
  updateBaudHint();
  render();
}

function updateBaudHint() {
  const hint = $('baudHint');
  if (!conn) { hint.textContent = 'Auto sceglie la più veloce sicura per il convertitore della scheda.'; return; }
  hint.textContent = conn.nativeUsb
    ? 'USB nativa: va sempre alla massima velocità, il valore non conta.'
    : `Auto: ${autoFlashBaud(conn)} baud per ${BRIDGE_NAME(conn)}.`;
}

// Opens the browser's device chooser. Call it straight from a tap, before any other await.
async function choose() {
  const api = pickApi($('api').value);
  if (!api) throw new UserMsg('Questo browser non può usare la USB. Apri la pagina in Chrome.');
  if (!libsOk(api)) throw new UserMsg(libs.done ? 'Librerie non caricate: serve internet al primo avvio.' : 'Librerie ancora in caricamento, riprova tra un attimo.');
  let c;
  try {
    c = await requestPort(api, { all: $('showAll').checked });
  } catch (e) {
    if (e?.name === 'NotFoundError') {
      if (api !== 'serial' || !isAndroid) throw new UserMsg('Nessun dispositivo scelto.');
      const m = new UserMsg('Non vedi la scheda? Su Android prova il collegamento WebUSB.');
      m.fallback = true;
      throw m;
    }
    throw new UserMsg(e instanceof Error && /FTDI/.test(e.message) ? e.message : 'Accesso USB non riuscito: ' + (e?.message ?? e));
  }
  if (!sameBoard(c, conn)) board = null;
  conn = c;
  showDevice();
  return conn;
}

// Switches to WebUSB and repeats the tap, still inside the user's gesture.
function offerWebUsb(e, retry) {
  if (!e?.fallback) return false;
  toast(e.message, {
    label: 'Usa WebUSB',
    run: () => {
      $('api').value = 'webusb';
      store.set('api', 'webusb');
      $('api').dispatchEvent(new Event('change'));
      retry.click();
    },
  });
  return true;
}

$('pickDev').addEventListener('click', async () => {
  if (busy || probing) return;
  const wasMonitoring = monitor.running;
  try { await choose(); } catch (e) { if (!offerWebUsb(e, $('pickDev'))) toast(e.message); return; }
  if (wasMonitoring) { await monitor.stop(); startMonitor(conn); return; }
  if ($('autoProbe').checked) runProbe({ auto: true });
});
$('probeBtn').addEventListener('click', () => runProbe({ force: true }));

// Reads chip, flash and MAC through the bootloader, then lets the board run again.
// auto: started by plugging in, by Scegli or at startup. A board that was just plugged in is often
// still booting (and Android may still be handing it to Chrome), so wait a moment and retry quietly.
async function runProbe({ force = false, auto = false, settle = 0 } = {}) {
  if (!conn || busy || probing) return;
  const wasMonitoring = monitor.running;
  if (wasMonitoring && !force) return;
  probing = true;
  setHud('probing');
  setRing(0);
  $('probeBtn').disabled = true;
  $('hudEyebrow').textContent = 'Scansione in corso';
  $('devGuess').textContent = 'Leggo chip, flash e MAC dal bootloader…';
  syncControls();
  const tries = auto ? 3 : 1;
  try {
    if (wasMonitoring) await monitor.stop();
    if (settle) await sleep(settle);
    for (let i = 1; ; i++) {
      try {
        const fresh = await findAgain(conn).catch(() => null);
        if (!fresh) throw new UserMsg('Non trovo più la scheda: ricollegala.');
        conn = fresh;
        board = await probe(conn, { manual: $('manual').checked, terminal: probeTerminal });
        break;
      } catch (e) {
        log(`Scansione, tentativo ${i}/${tries}: ${e?.message ?? e}`);
        if (i >= tries) throw e;
        $('devGuess').textContent = `La scheda si sta ancora avviando, riprovo… (${i + 1}/${tries})`;
        await sleep(1200 * i);
      }
    }
    haptic(25);
    toast(`Riconosciuta: ${guessBoard(conn, board.chip)}`);
  } catch (e) {
    console.error(e);
    board = null;
    toast(e instanceof UserMsg ? e.message : explain(e, conn), conn ? { label: 'Riprova', run: () => runProbe({ force: true }) } : null);
    haptic([60, 40, 60]);
  } finally {
    probing = false;
    quiet();
    showDevice();
    syncControls();
    if (wasMonitoring && conn) {
      const again = await waitForPort(conn, { timeout: 6000 });
      if (again) { conn = again; startMonitor(again); }
    }
  }
}

// ---------- plug and play ----------
let plugApi = null;
let quietUntil = 0;   // plug noise right after we reset the board is ignored
let unplugTimer = null;
const quiet = (ms = 5000) => { quietUntil = Date.now() + ms; };
function eventConn(e) {
  const api = pickApi($('api').value);
  if (!api || !libsOk(api)) return null;
  try { return connFromEvent(api, e); } catch { return null; }
}
function onPlug(e) {
  const c = eventConn(e);
  if (!c) return;
  if (conn && sameBoard(c, conn)) clearTimeout(unplugTimer); // came back after a reset
  if (busy || probing || monitor.running) return;
  if (Date.now() < quietUntil) { if (conn && sameBoard(c, conn)) conn = c; return; }
  if (conn && !sameBoard(c, conn)) return; // keep the board the user chose
  const isNew = !conn;
  conn = c;
  if (isNew) board = null;
  showDevice();
  if ($('autoProbe').checked && (isNew || !board)) runProbe({ auto: true, settle: 900 });
}
function onUnplug(e) {
  const c = eventConn(e);
  if (!c || !sameBoard(c, conn) || busy || probing || monitor.running) return;
  // A reset also unplugs the board for a moment: only give up if it stays away.
  clearTimeout(unplugTimer);
  unplugTimer = setTimeout(async () => {
    if (busy || probing || monitor.running || !conn) return;
    if (await findAgain(conn).catch(() => null)) return; // it came back
    conn = null;
    board = null;
    showDevice();
    scramble($('devName'), 'Scheda scollegata');
    $('devGuess').textContent = 'Ricollegala: la riconosco da sola.';
  }, Math.max(2500, quietUntil - Date.now() + 1500));
}
function watchPlug() {
  const api = pickApi($('api').value);
  if (plugApi === api) return;
  const target = (a) => (a === 'serial' ? navigator.serial : navigator.usb);
  if (plugApi) { target(plugApi)?.removeEventListener?.('connect', onPlug); target(plugApi)?.removeEventListener?.('disconnect', onUnplug); }
  plugApi = api;
  if (api) { target(api)?.addEventListener?.('connect', onPlug); target(api)?.addEventListener?.('disconnect', onUnplug); }
}

// ---------- logs ----------
const logEl = $('log');
function log(s = '', newline = true) {
  logEl.append(String(s) + (newline ? '\n' : ''));
  logEl.scrollTop = logEl.scrollHeight;
  const lines = logEl.textContent.trimEnd().split('\n');
  $('last').textContent = lines[lines.length - 1] ?? '';
}
const terminal = { clean() { logEl.textContent = ''; $('last').textContent = ''; }, writeLine: (s) => log(s), write: (s) => log(s, false) };
const probeTerminal = { clean() {}, writeLine: (s) => log(s), write: (s) => log(s, false) };
function status(text, kind = '') { const el = $('status'); el.textContent = text; el.className = kind; }
async function copy(text, btn) {
  const el = btn.querySelector('.lbl') ?? btn;
  const label = el.textContent;
  try { await navigator.clipboard.writeText(text); el.textContent = 'Copiato'; } catch { el.textContent = 'Non riuscito'; }
  setTimeout(() => { el.textContent = label; }, 1500);
}
$('copyLog').addEventListener('click', () => copy(logEl.textContent, $('copyLog')));

// ---------- firmware list ----------
const PRESETS = [0x0, 0x1000, 0x8000, 0x10000];

async function addFiles(list) {
  for (const f of list) {
    const data = new Uint8Array(await f.arrayBuffer());
    if (!data.length) { toast(f.name + ' è vuoto.'); continue; }
    files.push({ id: nextId++, name: f.name, data, ...analyze(f.name, data) });
  }
  render();
  if (files.length) status('Controlla chip e indirizzi, poi tocca «Flasha».');
}

function render() {
  const target = board?.chip?.name;
  $('list').innerHTML = files.map((f) => {
    const unknown = !!f.chip?.unknown;
    const mismatch = target && f.chip && !unknown && f.chip.name !== target;
    const match = target && f.chip && f.chip.name === target;
    const chip = f.chip ? `<span class="tag${unknown || mismatch ? ' bad' : match ? ' ok' : ''}">${match ? icon('check') : ''}${esc(f.chip.name)}</span>` : '';
    const presets = PRESETS.map((a) => `<button type="button" data-set="${f.id}" data-addr="${a}" aria-pressed="${a === f.offset}">${hex(a)}</button>`).join('');
    return `<li class="file">
      <span class="avatar${unknown || mismatch ? ' bad' : ''}">${icon('memory')}</span>
      <div><strong class="fname">${esc(f.name)}</strong><span class="fmeta">${size(f.data.length)} · ${esc(KIND_LABEL[f.kind])} ${chip}</span></div>
      <button type="button" class="icon-btn small x" data-del="${f.id}" aria-label="Rimuovi ${esc(f.name)}" title="Rimuovi">${icon('delete')}</button>
      <div class="file-addr">
        <div class="field"><input id="off-${f.id}" data-id="${f.id}" value="${hex(f.offset)}" placeholder=" " autocomplete="off" autocapitalize="off" spellcheck="false"><label for="off-${f.id}">Indirizzo</label></div>
        <div class="seg" role="group" aria-label="Indirizzi comuni">${presets}</div>
      </div>
    </li>`;
  }).join('');
  $('dropTitle').textContent = files.length ? 'Aggiungi altri file' : 'Tocca per scegliere i file .bin';
  const total = files.reduce((s, f) => s + f.data.length, 0);
  const chips = [...new Set(files.filter((f) => f.chip).map((f) => f.chip.name))];
  $('fsum').textContent = files.length ? [`${files.length} file`, size(total), ...chips].join(' · ') : '';
  check();
}

function check() {
  const { msgs, block: blocked } = checkFiles(files);
  let block = blocked;
  const target = board?.chip?.name;
  if (target) {
    for (const f of files) {
      if (f.chip && !f.chip.unknown && f.chip.name !== target) { msgs.push({ level: 'err', text: `${f.name} è per ${f.chip.name}, ma la scheda collegata è ${target}.` }); block = true; }
    }
  }
  if (board?.flashBytes) {
    for (const f of files) {
      if (Number.isFinite(f.offset) && f.offset + f.data.length > board.flashBytes) { msgs.push({ level: 'err', text: `${f.name} non entra nei ${board.flashSize} di flash della scheda.` }); block = true; }
    }
  }
  for (const f of files) {
    const valid = Number.isFinite(f.offset) && f.offset % 0x1000 === 0;
    $('off-' + f.id)?.classList.toggle('invalid', !valid);
    for (const b of document.querySelectorAll(`[data-set="${f.id}"]`)) b.setAttribute('aria-pressed', String(Number(b.dataset.addr) === f.offset));
  }
  $('issues').innerHTML = msgs.map((m) => `<li class="${m.level}">${icon(m.level === 'err' ? 'error' : 'warning')}<span>${esc(m.text)}</span></li>`).join('');
  $('go').disabled = busy || probing || !files.length || block;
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

// ---------- last firmware ----------
const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'pochi secondi fa';
  if (s < 3600) return `${Math.round(s / 60)} min fa`;
  if (s < 86400) return `${Math.round(s / 3600)} ore fa`;
  return new Date(t).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
};
let lastRecord = null;
async function showLast() {
  lastRecord = await loadLast();
  $('lastCard').hidden = !lastRecord;
  if (!lastRecord) return;
  const totalSize = lastRecord.files.reduce((s, f) => s + f.data.length, 0);
  $('lastName').textContent = lastRecord.files.map((f) => f.name).join(' + ');
  $('lastMeta').textContent = [lastRecord.chip, size(totalSize), ago(lastRecord.at)].filter(Boolean).join(' · ');
}
$('lastLoad').addEventListener('click', () => {
  if (!lastRecord || busy) return;
  files = lastRecord.files.map((f) => ({ id: nextId++, name: f.name, data: new Uint8Array(f.data), ...analyze(f.name, new Uint8Array(f.data)), offset: f.offset }));
  render();
  status('Ultimo firmware ricaricato: tocca «Flasha».');
  haptic(15);
});
$('forgetLast').addEventListener('click', async () => { await clearLast(); await showLast(); toast('Ultimo firmware dimenticato.'); });

// ---------- busy state ----------
function syncControls() {
  const lock = busy || probing;
  $('pick').disabled = lock;
  $('pickBtn').setAttribute('aria-disabled', String(lock));
  for (const el of document.querySelectorAll('#list input, #list button, #erase, #manual, #baud, #api, #showAll, #pickDev, #lastLoad')) el.disabled = lock;
  $('monConnect').disabled = lock;
  $('probeBtn').disabled = lock || !conn;
  $('go').classList.toggle('busy', busy);
  $('goLabel').textContent = busy ? 'Flash in corso…' : 'Flasha';
  check();
  keepAwake();
}

// ---------- screen wake lock (flashing, monitoring) ----------
let wake = null;
async function keepAwake() {
  const need = busy || probing || monitor?.state === 'on' || monitor?.state === 'wait' || monitor?.state === 'baud';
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
const STAGES = ['connect', 'erase', 'write', 'verify', 'reset'];
function setStage(stage, { fail = false } = {}) {
  const idx = STAGES.indexOf(stage);
  const erase = $('erase').checked;
  for (const li of $('stepper').children) {
    const i = STAGES.indexOf(li.dataset.stage);
    const skip = li.dataset.stage === 'erase' && !erase;
    li.classList.toggle('skip', skip);
    li.classList.toggle('done', !skip && (stage === 'done' || i < idx));
    li.classList.toggle('on', i === idx);
  }
  $('stepper').classList.toggle('fail', fail);
}
const kb = (bps) => (bps >= 1048576 ? `${(bps / 1048576).toFixed(2)} MB/s` : `${Math.round(bps / 1024)} KB/s`);
const mmss = (s) => (s == null ? '—' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
function progress({ p, speed, eta }) {
  const b = $('bar');
  b.style.width = Math.max(0, Math.min(1, p)) * 100 + '%';
  b.classList.toggle('done', p >= 1 && !busy);
  setRing(p);
  $('chipPct').textContent = busy ? `${Math.round(p * 100)}%` : '';
  $('fsPct').textContent = `${Math.round(p * 100)}%`;
  $('fsSpeed').textContent = speed ? kb(speed) : '— KB/s';
  $('fsEta').textContent = eta != null ? `ETA ${mmss(eta)}` : '—';
}

$('go').addEventListener('click', async () => {
  if (busy || probing || !files.length || check().block) return;
  let c = conn;
  if (!c) {
    try { c = await choose(); } catch (e) { if (!offerWebUsb(e, $('go'))) status(e.message, 'err'); return; }
  }
  busy = true;
  syncControls();
  terminal.clean();
  progress({ p: 0 });
  setStage('connect');
  setHud('flashing');
  const t0 = performance.now();
  let stage = 'connect';
  try {
    if (monitor.running) await monitor.stop();
    // The board may have re-enumerated since it was picked (BOOT pressed, unplugged…).
    const fresh = await findAgain(c).catch(() => null);
    if (!fresh) throw new UserMsg('Non trovo più la scheda. Ricollegala e tocca «Cambia» per sceglierla di nuovo.');
    conn = c = fresh;
    const info = await flash({
      conn: c,
      files,
      erase: $('erase').checked,
      manual: $('manual').checked,
      baud: $('baud').value === 'auto' ? autoFlashBaud(c) : Number($('baud').value),
      terminal,
      onStage: (s) => { stage = s; setStage(s); },
      onStatus: (t) => status(t),
      onProgress: progress,
      onInfo: (i) => { board = i; showDevice(); setHud('flashing'); setRing(0); },
    });
    board = info;
    busy = false;
    setStage('done');
    progress({ p: 1 });
    setHud('done');
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    status(`Fatto in ${secs} s: ${info.chip?.name ?? 'la scheda'} è ripartito con il nuovo firmware.`, 'ok');
    log(`Completato in ${secs} s.`);
    haptic([30, 50, 30]);
    if (await saveLast(files, info.chip?.name)) showLast();
    if ($('thenMonitor').checked) {
      showTab('monitor');
      monitor.note('— dopo il flash —');
      const again = await waitForPort(c, { timeout: 8000 });
      if (again) { conn = again; startMonitor(again); }
      else setMonState('La scheda non è ricomparsa: premi RESET e tocca «Collega».', 'warn');
    }
    setTimeout(() => { if (!busy && !probing && hud.dataset.state === 'done') setHud('ready'); }, 2500);
  } catch (e) {
    console.error(e);
    busy = false;
    log('Errore: ' + (e?.message ?? e));
    setStage(stage, { fail: true });
    setHud('error');
    status(e instanceof UserMsg ? e.message : explain(e, c), 'err');
    haptic([80, 50, 80]);
    if (!(e instanceof UserMsg)) $('logbox').open = true;
    setTimeout(() => { if (!busy && !probing && hud.dataset.state === 'error') showDevice(); }, 4000);
  } finally {
    busy = false;
    quiet(8000);
    $('chipPct').textContent = '';
    syncControls();
    $('probeBtn').disabled = !conn;
  }
});

// ---------- monitor ----------
const term = $('term');
const plotter = new Plotter($('plot'), $('legend'));
const counts = { E: 0, W: 0 };
const monitor = new Monitor({ out: term, onState: onMonState, onLine, onBaud });
monitor.autoscroll = $('monScroll').checked;
term.classList.toggle('show-ts', $('monTs').checked);

function setMonState(text, kind = '') { const el = $('monState'); el.textContent = text; el.className = 'mstate ' + kind; }
function monBaudLabel() {
  if (monitor.conn?.nativeUsb) return 'USB nativa';
  return `${monitor.baud} baud${$('monBaud').value === 'auto' ? ' (auto)' : ''}`;
}
function onMonState(state, detail, c) {
  const on = state === 'on';
  $('monConnectLabel').textContent = state === 'off' ? 'Collega' : 'Scollega';
  $('monConnectIcon').setAttribute('href', state === 'off' ? '#i-link' : '#i-unlink');
  $('monConnect').classList.toggle('filled', state === 'off');
  $('monConnect').classList.toggle('tonal', state !== 'off');
  $('monReset').disabled = !on;
  $('sendText').disabled = !on;
  $('sendBtn').disabled = !on;
  $('monDot').hidden = state === 'off';
  if (on) {
    if (c && !sameBoard(c, conn)) board = null;
    conn = c;
    showDevice();
    setMonState(`Collegato · ${c.name} · ${monBaudLabel()}`, 'ok');
  } else if (state === 'baud') setMonState(`Rilevo la velocità… prova ${detail} baud`, 'warn');
  else if (state === 'wait') setMonState('In attesa della scheda: reset, deep sleep o cavo scollegato…', 'warn');
  else setMonState('Scollegato.');
  keepAwake();
}
function onBaud(r) {
  if (r.native) return;
  if (r.silent) monitor.note('— la scheda non trasmette nulla: resto a 115200 baud —');
  else monitor.note(`— velocità rilevata: ${r.baud} baud${r.unsure ? ' (probabile)' : ''} —`);
}

// Every complete line from the board: levels, crashes, reset reasons, numbers.
function onLine(text, div) {
  const lvl = levelOf(text);
  if (lvl) {
    div.classList.add('lv-' + lvl);
    if (lvl in counts) { counts[lvl]++; $('cnt' + lvl).textContent = counts[lvl]; }
  }
  const crash = crashOf(text);
  if (crash) {
    div.classList.add('crash');
    showAlert({ kind: 'err', icon: 'bug', title: 'La scheda è andata in crash', text: crash });
    haptic([100, 60, 100]);
  }
  const rst = resetOf(text);
  if (rst) {
    const chip = $('rstChip');
    chip.textContent = `riavvio: ${rst.label}`;
    chip.hidden = false;
    if (/brown/i.test(rst.name)) showAlert({ kind: 'warn', icon: 'warning', title: 'Riavvio per brownout', text: 'Alimentazione insufficiente: prova un altro cavo o porta.' });
  }
  const values = valuesOf(text);
  if (values.length) {
    plotter.push(values);
    const n = plotter.count;
    $('cntSeries').hidden = !n;
    $('cntSeries').textContent = n;
  }
}

function showAlert({ kind = 'err', icon: ic = 'bug', title, text, action, onAction }) {
  const a = $('monAlert');
  a.className = 'alert' + (kind === 'warn' ? ' warn' : '');
  $('alertIcon').setAttribute('href', '#i-' + ic);
  $('alertTitle').textContent = title;
  $('alertText').textContent = text ?? '';
  const btn = $('alertAction');
  btn.hidden = !action;
  btn.textContent = action ?? '';
  btn.onclick = onAction ?? null;
  a.hidden = false;
}
$('alertClose').addEventListener('click', () => { $('monAlert').hidden = true; });

// Unreadable text usually means the wrong baud rate.
setInterval(() => {
  if (monitor.state !== 'on' || monitor.conn?.nativeUsb || $('monAlert').hidden === false) return;
  if (monitor.sampled > 200 && monitor.quality < 0.6) {
    showAlert({
      kind: 'warn', icon: 'speed', title: `Testo illeggibile a ${monitor.baud} baud`, text: 'Probabilmente la velocità non è quella del firmware.',
      action: 'Rileva', onAction: () => { $('monAlert').hidden = true; $('monBaud').value = 'auto'; store.set('monBaud', 'auto'); monitor.setBaud('auto'); },
    });
  }
}, 1500);

function startMonitor(c) {
  const v = $('monBaud').value;
  monitor.start(c, v === 'auto' ? 'auto' : Number(v));
}

$('monConnect').addEventListener('click', async () => {
  if (busy || probing) return;
  if (monitor.running) { await monitor.stop(); return; }
  let c = conn;
  if (!c) {
    try { c = await choose(); } catch (e) { if (!offerWebUsb(e, $('monConnect'))) setMonState(e.message, 'err'); return; }
  }
  const fresh = await findAgain(c).catch(() => null);
  startMonitor(fresh ?? c);
});
$('monBaud').addEventListener('change', () => { const v = $('monBaud').value; monitor.setBaud(v === 'auto' ? 'auto' : Number(v)); });
$('monReset').addEventListener('click', () => monitor.reset().catch((e) => toast('Reset non riuscito: ' + e.message)));
$('monClear').addEventListener('click', () => {
  monitor.clear();
  plotter.clear();
  counts.E = counts.W = 0;
  $('cntE').textContent = '0';
  $('cntW').textContent = '0';
  $('cntSeries').hidden = true;
  $('monAlert').hidden = true;
  $('rstChip').hidden = true;
});
$('monTs').addEventListener('change', () => term.classList.toggle('show-ts', $('monTs').checked));
$('monScroll').addEventListener('change', () => { monitor.autoscroll = $('monScroll').checked; if (monitor.autoscroll) term.scrollTop = term.scrollHeight; });
$('plotPause').addEventListener('change', () => { plotter.paused = $('plotPause').checked; });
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
function setView(plot) {
  $('viewText').setAttribute('aria-pressed', String(!plot));
  $('viewPlot').setAttribute('aria-pressed', String(plot));
  term.hidden = plot;
  $('plotWrap').hidden = !plot;
  $('filters').hidden = plot;
  plotter.show(plot);
}
$('viewText').addEventListener('click', () => setView(false));
$('viewPlot').addEventListener('click', () => setView(true));
$('filters').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  for (const x of $('filters').children) x.setAttribute('aria-pressed', String(x === b));
  if (b.dataset.filter === 'all') delete term.dataset.filter; else term.dataset.filter = b.dataset.filter;
  term.scrollTop = term.scrollHeight;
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

// ---------- startup ----------
showTab(TABS.includes(store.get('tab', 'flash')) ? store.get('tab', 'flash') : 'flash');
showDevice();
showLast();
Promise.all([libsReady, platformReady]).then(async () => {
  showSupport();
  if (libs.error) log('Errore caricamento esptool-js: ' + (libs.error.message ?? libs.error));
  const api = pickApi($('api').value);
  if (!api || !libsOk(api)) return;
  watchPlug();
  // A board allowed before and already plugged in: pick it up straight away.
  try {
    const boards = await grantedBoards(api);
    if (boards.length === 1 && !conn) {
      conn = boards[0];
      showDevice();
      if ($('autoProbe').checked) runProbe({ auto: true });
    }
  } catch { /* no permission yet */ }
});

// ---------- touches: ripple, app bar on scroll ----------
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.btn, .icon-btn, .chip, .seg button, .nav-ind, details.card > summary, .dropzone, .legend-chip');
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

// ---------- offline / updates ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // When a new version takes over, reload once, but never during a flash, a scan or a monitor session.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if (!busy && !probing && !monitor.running) location.reload();
    else toast('Nuova versione disponibile: ricarica la pagina quando hai finito.');
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
