// Silicon Labs CP210x (CP2102/CP2104/...) over WebUSB, shaped like a Web Serial SerialPort
// so esptool-js and the monitor can use it. Protocol per Silicon Labs AN571.

const REQ = { IFC_ENABLE: 0x00, SET_LINE_CTL: 0x03, SET_MHS: 0x07, PURGE: 0x12, SET_BAUDRATE: 0x1E };
const UART_ENABLE = 0x0001;
const LINE_8N1 = 0x0800;
const MHS_WRITE_DTR = 0x0100, MHS_WRITE_RTS = 0x0200;

export class Cp210xPort {
  constructor(device) {
    this.device = device;
    this.readable = null;
    this.writable = null;
    this.signals = { dataTerminalReady: false, requestToSend: false };
  }

  getInfo() {
    return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
  }

  async open({ baudRate = 115200 } = {}) {
    const d = this.device;
    if (d.opened) await d.close();
    await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    const iface = d.configuration.interfaces.find((i) => i.alternates.some((a) => a.interfaceClass === 0xFF)) ?? d.configuration.interfaces[0];
    this.ifn = iface.interfaceNumber;
    await d.claimInterface(this.ifn);
    const alt = iface.alternate ?? iface.alternates[0];
    this.epIn = alt.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk')?.endpointNumber;
    this.epOut = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk')?.endpointNumber;
    if (this.epIn == null || this.epOut == null) throw new Error('CP210x: endpoint bulk non trovati');
    await this.ctrl(REQ.IFC_ENABLE, UART_ENABLE);
    await this.ctrl(REQ.SET_LINE_CTL, LINE_8N1);
    await this.setBaudRate(baudRate);
    await this.ctrl(REQ.PURGE, 0x000F).catch(() => {});
    await this.setSignals({});
    this.makeStreams();
  }

  ctrl(request, value, data) {
    const setup = { requestType: 'vendor', recipient: 'interface', request, value, index: this.ifn };
    return this.device.controlTransferOut(setup, data);
  }

  async setBaudRate(baud) {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setUint32(0, baud, true);
    await this.ctrl(REQ.SET_BAUDRATE, 0, buf);
  }

  async setSignals(s = {}) {
    if ('dataTerminalReady' in s) this.signals.dataTerminalReady = !!s.dataTerminalReady;
    if ('requestToSend' in s) this.signals.requestToSend = !!s.requestToSend;
    const value = (this.signals.dataTerminalReady ? 1 : 0) | (this.signals.requestToSend ? 2 : 0) | MHS_WRITE_DTR | MHS_WRITE_RTS;
    await this.ctrl(REQ.SET_MHS, value);
  }

  makeStreams() {
    const d = this.device, epIn = this.epIn, epOut = this.epOut;
    this.readable = new ReadableStream({
      // Keep reading until real data arrives: a pull that enqueues nothing would stall the reader.
      async pull(controller) {
        for (;;) {
          const r = await d.transferIn(epIn, 4096);
          if (r.status === 'stall') { await d.clearHalt('in', epIn); continue; }
          if (r.data && r.data.byteLength) {
            controller.enqueue(new Uint8Array(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength)));
            return;
          }
        }
      },
    });
    this.writable = new WritableStream({
      async write(chunk) {
        const r = await d.transferOut(epOut, chunk);
        if (r.status === 'stall') { await d.clearHalt('out', epOut); await d.transferOut(epOut, chunk); }
      },
    });
  }

  async close() {
    const d = this.device;
    try { await this.ctrl(REQ.IFC_ENABLE, 0); } catch { /* device may be gone */ }
    try { await d.releaseInterface(this.ifn); } catch { /* ignore */ }
    try { if (d.opened) await d.close(); } catch { /* ignore */ }
    this.readable = null;
    this.writable = null;
  }
}
