// A file's bytes as they come, from a download, a disk or memory.
"use strict";

// `total` is how many there are, or 0 if that isn't known, and `verb` what's happening: Downloading or Reading. progress(source) is
// called as they come, and stops the file by throwing.
class ByteSource {
  constructor(stream, { name = "", total = 0, verb = "Reading", progress = null } = {}) {
    Object.assign(this, { reader: stream.getReader(), name, total, verb, progress, held: new Uint8Array(0), got: 0, ended: false });
  }
  // Waits for more bytes, after those held; false at the end.
  async more() {
    if (this.ended) return false;
    let next;
    try { next = await this.reader.read(); }
    catch (e) { throw new Error(`${this.verb} ${this.name} stopped after ${this.soFar()} (${e.message})`); }
    if (next.done) this.ended = true;
    else {
      const chunk = next.value;
      this.got += chunk.length;
      if (!this.held.length) this.held = chunk;
      else {
        const both = new Uint8Array(this.held.length + chunk.length);
        both.set(this.held);
        both.set(chunk, this.held.length);
        this.held = both;
      }
    }
    if (this.progress) this.progress(this);
    return !next.done;
  }
  soFar() { return this.total > this.got ? `${mb(this.got).replace(" MB", "")} of ${mb(this.total)}` : mb(this.got); }
  // The next n bytes, or as many as there are, left where they are.
  async peek(n) {
    while (this.held.length < n && await this.more());
    return this.held.subarray(0, n);
  }
  // The next n bytes, which have to be held.
  take(n) {
    const out = this.held.subarray(0, n);
    this.held = this.held.subarray(n);
    return out;
  }
  // All that's left, as an ArrayBuffer.
  async all() {
    // Right in place if the total is what comes. It isn't for a compressed download, whose total is its size before it's unpacked.
    let out = new Uint8Array(Math.max(this.total, this.held.length)), at = 0;
    do {
      const chunk = this.take(this.held.length);
      if (at + chunk.length > out.length) {
        const larger = new Uint8Array(Math.max(at + chunk.length, out.length * 2));
        larger.set(out.subarray(0, at));
        out = larger;
      }
      out.set(chunk, at);
      at += chunk.length;
    } while (await this.more());
    return at === out.length ? out.buffer : out.slice(0, at).buffer;
  }
  // Stops what's still coming.
  cancel() { this.reader.cancel().catch(() => {}); }
}

// Lets the page draw and take input during a long computation: waits a turn if the last wait was over 12 ms ago.
let turnEnded = 0;
const turns = new MessageChannel(), waiting = [];
turns.port1.onmessage = () => waiting.shift()();
async function breathe() {
  if (performance.now() - turnEnded < 12) return;
  await new Promise(r => { waiting.push(r); turns.port2.postMessage(0); });
  turnEnded = performance.now();
}
