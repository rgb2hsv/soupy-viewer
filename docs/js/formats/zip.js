// Zips, read from the start as they come, so their files can be used before the rest is there.
"use strict";

// Gives each file in the order they're in: { name, chunks }, its unpacked bytes as an async iterable of Uint8Arrays, to be read before
// the next file is asked for. A zip's directory, at its end, isn't needed: each file has a header of its own.
async function* zipFiles(source) {
  const name = source.name, short = () => new Error(`${name} is cut short: it ends after ${source.soFar()}`);
  const Local = 0x04034b50, Directory = 0x02014b50, End = 0x06054b50;
  for (;;) {
    const start = await source.peek(30);
    if (start.length < 4) throw short();
    const header = new DataView(start.buffer, start.byteOffset, start.length), signature = header.getUint32(0, true);
    if (signature === Directory || signature === End) break; // every file has come
    if (signature !== Local) throw new Error(`${name} is damaged: a file of its zip doesn't begin where the one before it ends`);
    if (start.length < 30) throw short();
    const flags = header.getUint16(6, true), method = header.getUint16(8, true), packed = header.getUint32(18, true);
    const nameLength = header.getUint16(26, true), length = 30 + nameLength + header.getUint16(28, true);
    if ((await source.peek(length)).length < length) throw short();
    const file = new TextDecoder().decode(source.take(length).subarray(30, 30 + nameLength));
    if (flags & 1) throw new Error(`${name}'s ${file} is encrypted`);
    if (method !== 0 && method !== 8) throw new Error(`${name}'s ${file} is compressed in a way this viewer can't read (method ${method})`);
    if (packed === 0xffffffff) throw new Error(`${name}'s ${file} is too large for this viewer`);
    const raw = flags & 8 ? untilDescriptor(source, short) : exactly(source, packed, short);
    yield { name: file, chunks: method === 8 ? inflated(raw, `${name}'s ${file} is damaged`) : raw };
  }
  do source.take(source.held.length); while (await source.more()); // the directory
}

// The name of a zip's first file, before it's read; "" if there isn't one.
async function firstFileOf(source) {
  const start = await source.peek(30);
  if (start.length < 30) return "";
  const length = start[26] | start[27] << 8;
  return new TextDecoder().decode((await source.peek(30 + length)).subarray(30, 30 + length));
}

async function* exactly(source, length, short) {
  for (let left = length; left > 0;) {
    if (!source.held.length && !await source.more()) throw short();
    const chunk = source.take(Math.min(left, source.held.length));
    left -= chunk.length;
    yield chunk;
  }
}

// A file whose size wasn't known when its header was written has it after its bytes, in a descriptor: a signature, a checksum, and its
// size packed and unpacked. The signature could be in the file too, but not with the size that's come so far.
async function* untilDescriptor(source, short) {
  for (let got = 0;;) {
    const held = source.held, view = new DataView(held.buffer, held.byteOffset, held.length);
    let at = held.indexOf(0x50), ends = false;
    for (; at >= 0; at = held.indexOf(0x50, at + 1)) {
      if (at + 16 > held.length) break; // not all here to tell
      if (view.getUint32(at, true) !== 0x08074b50 || view.getUint32(at + 8, true) !== got + at) continue;
      ends = true;
      break;
    }
    const sure = at < 0 ? held.length : at;
    if (sure > 0) { got += sure; yield source.take(sure); }
    if (ends) { source.take(16); return; }
    if (!await source.more()) throw short();
  }
}

async function* inflated(raw, damaged) {
  let failed = null;
  const packed = new ReadableStream({
    async pull(c) {
      try {
        const { done, value } = await raw.next();
        if (done) c.close(); else c.enqueue(value);
      } catch (e) { failed = e; c.error(e); }
    },
  }, { highWaterMark: 0 });
  const reader = packed.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  for (;;) {
    let next;
    try { next = await reader.read(); } catch (e) { throw failed || new Error(damaged); }
    if (next.done) return;
    yield next.value;
  }
}

// The whole of a file.
async function gather(chunks) {
  const parts = [];
  let length = 0;
  for await (const c of chunks) { parts.push(c); length += c.length; }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of parts) { out.set(c, at); at += c.length; }
  return out;
}
