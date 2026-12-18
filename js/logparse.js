// Understanding what the board prints: log levels, crashes, reset reasons and numbers to plot.

const IDF_LEVEL = /^([EWIDV]) \(\d+\)/;                 // ESP-IDF:   "E (1234) tag: …"
const ARDUINO_LEVEL = /^\[\s*\d+\]\[([EWIDV])\]/;       // Arduino:   "[  1234][E][file.cpp:12] …"
export function levelOf(line) {
  const m = IDF_LEVEL.exec(line) || ARDUINO_LEVEL.exec(line);
  return m ? m[1] : null;
}

const RESET_LABEL = {
  POWERON_RESET: 'accensione', POWERON: 'accensione', RTC_SW_SYS_RESET: 'riavvio software', SW_RESET: 'riavvio software',
  SW_CPU_RESET: 'riavvio software della CPU', RTCWDT_RTC_RESET: 'watchdog RTC', TG0WDT_SYS_RESET: 'watchdog di sistema',
  TG1WDT_SYS_RESET: 'watchdog di sistema', RTCWDT_SYS_RESET: 'watchdog RTC', INTRUSION_RESET: 'intrusione',
  TG0WDT_CPU_RESET: 'watchdog CPU', TG1WDT_CPU_RESET: 'watchdog CPU', RTCWDT_CPU_RESET: 'watchdog CPU',
  RTCWDT_BROWN_OUT_RESET: 'brownout (alimentazione)', DEEPSLEEP_RESET: 'risveglio da deep sleep', DSLEEP: 'risveglio da deep sleep',
  USB_UART_CHIP_RESET: 'reset da USB', USB_JTAG_CHIP_RESET: 'reset da USB', SUPER_WDT_RESET: 'super watchdog',
  GLITCH_RTC_RESET: 'glitch di alimentazione', EFUSE_RESET: 'errore eFuse', JTAG_RESET: 'reset da JTAG', CHIP_POWER_ON_RESET: 'accensione',
};
export function resetOf(line) {
  const m = /rst:0x([0-9a-f]+) \(([A-Z0-9_]+)\)/i.exec(line);
  if (!m) return null;
  return { code: parseInt(m[1], 16), name: m[2], label: RESET_LABEL[m[2]] ?? m[2].toLowerCase().replace(/_/g, ' ') };
}

const CRASHES = [
  [/Guru Meditation Error: Core\s*\d+ panic'ed \(([^)]+)\)/, (m) => `Guru Meditation: ${m[1]}`],
  [/abort\(\) was called at PC (0x[0-9a-f]+)/i, (m) => `abort() all'indirizzo ${m[1]}`],
  [/Brownout detector was triggered/i, () => 'Brownout: alimentazione insufficiente'],
  [/Task watchdog got triggered/i, () => 'Task watchdog scaduto'],
  [/Interrupt wdt timeout/i, () => 'Watchdog degli interrupt scaduto'],
  [/Stack canary watchpoint triggered \(([^)]+)\)/, (m) => `Stack overflow nel task ${m[1]}`],
  [/assert failed: (.{1,80})/, (m) => `assert fallito: ${m[1]}`],
  [/Fatal exception \((\d+)\)/, (m) => `Eccezione fatale ${m[1]} (ESP8266)`],
  [/^Exception \((\d+)\):/, (m) => `Eccezione ${m[1]} (ESP8266)`],
  [/Soft WDT reset/, () => 'Soft WDT reset (ESP8266)'],
];
export function crashOf(line) {
  for (const [re, fmt] of CRASHES) {
    const m = re.exec(line);
    if (m) return fmt(m);
  }
  return null;
}

// "temp=23.4", "Z: 512", or plotter style "12 34.5 -3". Values glued to letters (0x15, 3V3) are ignored.
const KV = /([A-Za-z_][\w.\[\]-]{0,23})\s*[:=]\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)(?![\w.])/g;
const NUMBERS_ONLY = /^\s*-?\d+(?:\.\d+)?(?:[\s,;\t]+-?\d+(?:\.\d+)?)*\s*$/;
export function valuesOf(line) {
  const body = line
    .replace(/^[EWIDV] \(\d+\)\s*[^:]*:\s*/, '')
    .replace(/^\[\s*\d+\]\[[EWIDV]\]\[[^\]]*\]\s*/, '');
  const out = [];
  for (const m of body.matchAll(KV)) out.push([m[1], Number(m[2])]);
  if (out.length) return out;
  if (NUMBERS_ONLY.test(body)) return body.trim().split(/[\s,;\t]+/).map((v, i) => [`v${i + 1}`, Number(v)]);
  return out;
}

// How much of a byte stream looks like text: used for auto-baud and the "unreadable" hint.
export function textScore(bytes) {
  let good = 0, letters = 0;
  for (const b of bytes) {
    if (b === 9 || b === 10 || b === 13 || b === 27 || (b >= 32 && b < 127)) good++;
    if ((b >= 65 && b <= 90) || (b >= 97 && b <= 122)) letters++;
  }
  const n = bytes.length;
  return { n, value: n ? good / n : 0, letters };
}
