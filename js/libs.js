// Third-party libraries, loaded from jsDelivr at pinned versions (cached offline by sw.js).
const SRC = {
  esptool: [
    'https://cdn.jsdelivr.net/npm/esptool-js@0.7.1/bundle.js',
    'https://cdn.jsdelivr.net/npm/esptool-js@0.7.1/+esm',
  ],
  polyfill: [
    'https://cdn.jsdelivr.net/npm/web-serial-polyfill@1.0.15/dist/serial.js',
    'https://cdn.jsdelivr.net/npm/web-serial-polyfill@1.0.15/+esm',
  ],
  md5: ['https://cdn.jsdelivr.net/npm/spark-md5@3.0.2/+esm'],
};

async function load(urls, pick) {
  let last;
  for (const url of urls) {
    try {
      const value = pick(await import(url));
      if (value) return value;
      last = new Error('export mancante in ' + url);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

export const libs = { esptool: null, polyfill: null, md5: null, error: null, done: false };

export const libsReady = Promise.allSettled([
  load(SRC.esptool, (m) => (m.ESPLoader && m.Transport ? m : null)).then((m) => { libs.esptool = m; }),
  load(SRC.polyfill, (m) => (m.serial && m.SerialPort ? m : null)).then((m) => { libs.polyfill = m; }),
  load(SRC.md5, (m) => { const x = m.default ?? m; return x && x.ArrayBuffer ? x : null; }).then((m) => { libs.md5 = m; }),
]).then((results) => {
  libs.done = true;
  const failed = results.find((r) => r.status === 'rejected');
  if (!libs.esptool && failed) libs.error = failed.reason;
  return libs;
});
