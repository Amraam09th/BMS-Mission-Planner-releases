"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const zlib = require("node:zlib");
const { transformHtml, writeNew, runCli } = require("./apply.cjs");

// This is the unmodified Windows x64 0.2.1 release. All offsets below are in
// its read-only asset data. A new release must be inspected independently.
const stockHash = "b5af3c4943bd20a0cd1bf5646f3c94d43fcaeb6c9ae4103558951458e618175f";
const indexHash = "60fabd75ff44dd24ce5d9d808aa79da7987bf81dda2c7120e5644b0ccabac68c";
const name = "/index.html";
const nextName = "/Manual/figs/hasform.jpg";
const start = 43758878;
const capacity = 1116579;
const end = start + capacity;
const descriptor = 85723952;
const sizeField = descriptor + 24;
const dataAddress = 0x1429bc51en;

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function decodeIndex(image) {
  const size = Number(image.readBigUInt64LE(sizeField));
  assert(size > 0 && size <= capacity, "Invalid length in the index asset descriptor");
  const stream = image.subarray(start, start + size);
  const decoded = zlib.brotliDecompressSync(stream, { info: true, maxOutputLength: 12 * 1024 * 1024 });
  assert.equal(decoded.engine.bytesWritten, size, "Incomplete index stream or incorrect stored length");
  return decoded.buffer;
}

function readStockIndex(image) {
  assert.equal(sha256(image), stockHash, "Expected the original Tactical Vector 0.2.1 x64 executable");
  assert.equal(image.toString("ascii", start - name.length, start), name);
  assert.equal(image.toString("ascii", end, end + nextName.length), nextName);
  // In Tauri's embedded asset table each entry is (key address, key length,
  // data address, data length). Verify the adjacent entry and both addresses.
  assert.equal(image.readBigUInt64LE(descriptor), dataAddress - BigInt(name.length));
  assert.equal(image.readBigUInt64LE(descriptor + 8), BigInt(name.length));
  assert.equal(image.readBigUInt64LE(descriptor + 16), dataAddress);
  assert.equal(image.readBigUInt64LE(sizeField), BigInt(capacity));
  assert.equal(image.readBigUInt64LE(descriptor + 32), dataAddress + BigInt(capacity));
  assert.equal(image.readBigUInt64LE(descriptor + 40), BigInt(nextName.length));
  const html = decodeIndex(image);
  assert.equal(sha256(html), indexHash, "Unexpected original index contents");
  return html.toString("utf8");
}

function verify(image, original, compressed, html) {
  // The shorter stream uses the front of the original allocation. Leave all
  // unused bytes, other assets, CSP configuration and native code identical.
  assert.equal(image.length, original.length);
  assert(image.subarray(0, start).equals(original.subarray(0, start)));
  assert(image.subarray(start, start + compressed.length).equals(compressed));
  assert(image.subarray(start + compressed.length, sizeField).equals(original.subarray(start + compressed.length, sizeField)));
  assert.equal(image.readBigUInt64LE(sizeField), BigInt(compressed.length));
  assert(image.subarray(sizeField + 8).equals(original.subarray(sizeField + 8)));
  assert(decodeIndex(image).equals(html), "Round-trip verification of the output index failed");
}

function build(input, output, options) {
  const original = fs.readFileSync(input);
  const html = transformHtml(readStockIndex(original), options);
  const content = Buffer.from(html, "utf8");
  const compressed = zlib.brotliCompressSync(content, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 }
  });
  assert(compressed.length <= capacity, "Progress UI exceeds this release's index allocation");
  const image = Buffer.from(original);
  compressed.copy(image, start);
  image.writeBigUInt64LE(BigInt(compressed.length), sizeField);
  verify(image, original, compressed, content);

  writeNew(output, image, written => verify(written, original, compressed, content));
  console.log(`Verified local Tactical Vector 0.2.1 build: ${output}\nSHA256 ${sha256(image)}`);
}

if (require.main === module) runCli("exe", build);
