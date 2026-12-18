// Picking a USB serial port and wrapping it so everything downstream sees a Web Serial SerialPort.
import { libs } from './libs.js';
import { Cp210xPort } from './drivers/cp210x.js';

export const VENDORS = { 0x303A: 'Espressif', 0x10C4: 'Silicon Labs', 0x1A86: 'WCH', 0x0403: 'FTDI' };
export const ESPRESSIF = 0x303A;
const CH34X_PIDS = [0x7522, 0x7523, 0x5523];

export const isAndroid = /Android/i.test(navigator.userAgent);
let androidMajor = null;
// Chrome's user agent hides the Android version; User-Agent Client Hints still give it.
export const platformReady = (isAndroid && navigator.userAgentData?.getHighEntropyValues)
  ? navigator.userAgentData.getHighEntropyValues(['platformVersion'])
    .then((v) => { androidMajor = parseInt(v.platformVersion, 10) || null; })
    .catch(() => {})
  : Promise.resolve();
export const getAndroidMajor = () => androidMajor;

// 'serial' = Web Serial (desktop, Android 17+), 'webusb' = WebUSB with our drivers.
export function pickApi(pref = 'auto') {
  if (pref === 'webusb') return 'usb' in navigator ? 'webusb' : null;
  if (pref === 'serial') return 'serial' in navigator ? 'serial' : null;
  if (isAndroid) {
    // Before Android 17, navigator.serial on Android reaches Bluetooth ports only.
    if ('serial' in navigator && androidMajor >= 17) return 'serial';
    return 'usb' in navigator ? 'webusb' : null;
  }
  if ('serial' in navigator) return 'serial';
  return 'usb' in navigator ? 'webusb' : null;
}

export function driverFor(vid, pid) {
  if (vid === 0x10C4) return 'cp210x';
  if (vid === 0x1A86 && CH34X_PIDS.includes(pid)) return 'ch34x';
  if (vid === 0x0403) return 'ftdi';
  return 'cdc';
}

export const DRIVER_LABEL = { cp210x: 'CP210x', ch34x: 'CH34x', ftdi: 'FTDI', cdc: 'CDC', native: 'Web Serial' };

function wrapUsb(device) {
  const driver = driverFor(device.vendorId, device.productId);
  if (driver === 'cp210x') return new Cp210xPort(device);
  if (driver === 'ch34x') return new libs.esptool.WebUSBSerialPort(device);
  if (driver === 'ftdi') throw new Error('I convertitori FTDI non sono supportati via WebUSB: prova Collegamento → Web Serial.');
  const P = libs.polyfill;
  return new P.SerialPort(device, {
    protocol: P.SerialPolyfillProtocol?.UsbCdcAcm,
    usbControlInterfaceClass: 2,
    usbTransferInterfaceClass: 10,
  });
}

const h4 = (n) => (n ?? 0).toString(16).toUpperCase().padStart(4, '0');

function describe(port, api, device = null) {
  const info = port.getInfo?.() ?? {};
  const vid = info.usbVendorId ?? device?.vendorId ?? null;
  const pid = info.usbProductId ?? device?.productId ?? null;
  const driver = api === 'serial' ? 'native' : driverFor(vid, pid);
  const name = device?.productName || (vid != null ? VENDORS[vid] ?? 'USB' : 'Porta seriale');
  return {
    port, api, vid, pid, driver, device,
    serialNumber: device?.serialNumber ?? null,
    name,
    meta: vid != null ? `${h4(vid)}:${h4(pid)} · ${DRIVER_LABEL[driver]}` : DRIVER_LABEL[driver],
    // Espressif's built-in USB ignores the baud rate; USB-UART bridges don't.
    nativeUsb: vid === ESPRESSIF,
    usbOtg: vid === ESPRESSIF && pid === 0x0002,
  };
}

// Must be called straight from a tap: it opens the browser's device chooser.
export async function requestPort(api, { all = false } = {}) {
  const vids = Object.keys(VENDORS).map(Number);
  if (api === 'serial') {
    const port = await navigator.serial.requestPort(all ? {} : { filters: vids.map((v) => ({ usbVendorId: v })) });
    return describe(port, 'serial');
  }
  const filters = all ? [] : [...vids.map((v) => ({ vendorId: v })), { classCode: 2 }];
  const device = await navigator.usb.requestDevice({ filters });
  return describe(wrapUsb(device), 'webusb', device);
}

// Finds the same board again without a tap, e.g. after a reset re-enumerated it.
export async function findAgain(conn) {
  if (!conn) return null;
  if (conn.api === 'serial') {
    const ports = await navigator.serial.getPorts();
    const live = (p) => p.connected !== false;
    if (ports.includes(conn.port) && live(conn.port)) return conn;
    const p = ports.find((x) => live(x) && x.getInfo().usbVendorId === conn.vid && x.getInfo().usbProductId === conn.pid);
    return p ? describe(p, 'serial') : null;
  }
  const devices = await navigator.usb.getDevices();
  const d = devices.find((x) => x.vendorId === conn.vid && x.productId === conn.pid && (!conn.serialNumber || x.serialNumber === conn.serialNumber));
  return d ? describe(wrapUsb(d), 'webusb', d) : null;
}

export async function waitForPort(conn, { timeout = 6000, interval = 400, cancelled = () => false } = {}) {
  const end = Date.now() + timeout;
  while (!cancelled()) {
    try {
      const c = await findAgain(conn);
      if (c) return c;
    } catch { /* keep trying */ }
    if (timeout && Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, interval));
  }
  return null;
}
