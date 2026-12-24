// Verifies the AIFF files written for vadpcm_enc: format, sample points and the INST sustain loop.

const AiffWriter = require("../../n64_libultra/AiffWriter");

const { test } = require("node:test");
const assert = require("node:assert");

/** Returns the chunks of an AIFF file as a Map from chunk id to data */
function parseChunks(data) {
    assert.strictEqual(data.toString("latin1", 0, 4), "FORM");
    assert.strictEqual(data.readUInt32BE(4), data.length - 8);
    assert.strictEqual(data.toString("latin1", 8, 12), "AIFF");

    const chunks = new Map();
    for (let offset = 12; offset < data.length;) {
        const size = data.readUInt32BE(offset + 4);
        chunks.set(data.toString("latin1", offset, offset + 4), data.subarray(offset + 8, offset + 8 + size));
        offset += 8 + size + (size & 1);
    }
    return chunks;
}

/** Decodes an 80 bit IEEE 754 extended precision value */
function readExtended80(data) {
    const exponent = data.readUInt16BE(0) & 0x7fff;
    const mantissa = data.readBigUInt64BE(2);
    return Number(mantissa) * Math.pow(2, exponent - 16383 - 63);
}

test("writes a mono 16 bit AIFF with the sample rate and points", () => {
    const chunks = parseChunks(AiffWriter.build([0, 1000, -1000, 32767, -32768], 32000));
    const comm = chunks.get("COMM");

    assert.deepStrictEqual([comm.readUInt16BE(0), comm.readUInt32BE(2), comm.readUInt16BE(6)], [1, 5, 16]);
    assert.strictEqual(readExtended80(comm.subarray(8)), 32000);

    const ssnd = chunks.get("SSND");
    assert.deepStrictEqual([ssnd.readUInt32BE(0), ssnd.readUInt32BE(4)], [0, 0]);
    assert.deepStrictEqual([0, 1, 2, 3, 4].map(i => ssnd.readInt16BE(8 + i * 2)), [0, 1000, -1000, 32767, -32768]);
});

test("encodes sample rates as 80 bit extended values", () => {
    for (const rate of [1, 8000, 22050, 32017, 44100, 48000, 96000]) {
        const comm = parseChunks(AiffWriter.build([0], rate)).get("COMM");
        assert.strictEqual(readExtended80(comm.subarray(8)), rate);
    }

    assert.throws(() => AiffWriter.build([0], 32016.5), /sample rate must be a positive integer/);
});

test("writes a loop as markers and the INST forward sustain loop", () => {
    const chunks = parseChunks(AiffWriter.build(new Array(100).fill(0), 32000, {start: 10, end: 90}));

    const mark = chunks.get("MARK");
    assert.strictEqual(mark.readUInt16BE(0), 2);
    // id, position, then a pascal string padded to an even length
    assert.deepStrictEqual([mark.readUInt16BE(2), mark.readUInt32BE(4), mark.toString("latin1", 9, 9 + mark[8])], [1, 10, "start"]);
    // "start" with its count byte is 6 bytes, already an even length, so the second marker follows directly
    assert.deepStrictEqual([mark.readUInt16BE(14), mark.readUInt32BE(16), mark.toString("latin1", 21, 21 + mark[20])], [2, 90, "end"]);
    // "end" with its count byte is 4 bytes
    assert.strictEqual(mark.length, 24);

    const inst = chunks.get("INST");
    assert.strictEqual(inst.length, 20);
    // sustain loop: forward play mode, start and end marker ids, release loop disabled
    assert.deepStrictEqual([inst.readUInt16BE(8), inst.readUInt16BE(10), inst.readUInt16BE(12), inst.readUInt16BE(14)], [1, 1, 2, 0]);
});

test("without a loop no markers are written and the sustain loop is disabled", () => {
    const chunks = parseChunks(AiffWriter.build([1, 2, 3], 22050));

    assert.ok(!chunks.has("MARK"));
    assert.strictEqual(chunks.get("INST").readUInt16BE(8), 0);
});

test("invalid loops fail", () => {
    assert.throws(() => AiffWriter.build([0, 0, 0], 32000, {start: 2, end: 2}), /invalid loop/);
    assert.throws(() => AiffWriter.build([0, 0, 0], 32000, {start: 0, end: 4}), /invalid loop/);
});
