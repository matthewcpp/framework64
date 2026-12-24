const fs = require("fs");

// marker ids used for the loop points in the MARK chunk
const LoopStartMarker = 1;
const LoopEndMarker = 2;

// INST chunk loop play modes
const NoLooping = 0;
const ForwardLooping = 1;

function chunk(id, data) {
    const header = Buffer.alloc(8);
    header.write(id, 0, "latin1");
    header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length & 1)]);
}

/** Encodes a sample rate as the 80 bit IEEE 754 extended precision value used by the AIFF COMM chunk */
function extended80(value) {
    const data = Buffer.alloc(10);

    if (!Number.isInteger(value) || value <= 0) {
        throw new Error(`sample rate must be a positive integer, found: ${value}`);
    }

    // the mantissa has an explicit leading 1 bit, so the value is shifted until its highest bit is bit 63
    const exponent = Math.floor(Math.log2(value));
    data.writeUInt16BE(16383 + exponent, 0);
    data.writeBigUInt64BE(BigInt(value) << BigInt(63 - exponent), 2);
    return data;
}

/** Writes a pascal string padded to an even length, including its count byte */
function pascalString(text) {
    const data = Buffer.alloc(1 + text.length + ((1 + text.length) & 1));
    data.writeUInt8(text.length, 0);
    data.write(text, 1, "latin1");
    return data;
}

/**
 * Returns the bytes of a mono 16 bit AIFF file.  points is an array of sample points.  When loop ({start, end}, in
 * sample points with end exclusive) is supplied, the loop is written as the INST chunk's forward sustain loop, which
 * vadpcm_enc encodes as the sound's loop.
 */
function build(points, sampleRate, loop = null) {
    const comm = Buffer.alloc(18);
    comm.writeUInt16BE(1, 0);
    comm.writeUInt32BE(points.length, 2);
    comm.writeUInt16BE(16, 6);
    extended80(sampleRate).copy(comm, 8);

    const ssnd = Buffer.alloc(8 + points.length * 2);
    for (let i = 0; i < points.length; i++) {
        ssnd.writeInt16BE(points[i], 8 + i * 2);
    }

    const chunks = [chunk("COMM", comm)];

    // INST: base note, detune, note and velocity ranges and gain are not used by vadpcm_enc
    const inst = Buffer.alloc(20);
    inst.writeUInt8(60, 0);
    inst.writeUInt8(0, 2);
    inst.writeUInt8(127, 3);
    inst.writeUInt8(1, 4);
    inst.writeUInt8(127, 5);

    if (loop !== null) {
        if (!Number.isInteger(loop.start) || !Number.isInteger(loop.end) || loop.start < 0 || loop.end > points.length || loop.start >= loop.end) {
            throw new Error(`invalid loop ${loop.start}-${loop.end} for ${points.length} sample points`);
        }

        const markers = [[LoopStartMarker, loop.start, "start"], [LoopEndMarker, loop.end, "end"]];
        const mark = Buffer.concat([
            Buffer.from([0, markers.length]),
            ...markers.map(([id, position, name]) => {
                const header = Buffer.alloc(6);
                header.writeUInt16BE(id, 0);
                header.writeUInt32BE(position, 2);
                return Buffer.concat([header, pascalString(name)]);
            })
        ]);
        chunks.push(chunk("MARK", mark));

        inst.writeUInt16BE(ForwardLooping, 8);
        inst.writeUInt16BE(LoopStartMarker, 10);
        inst.writeUInt16BE(LoopEndMarker, 12);
    }
    else {
        inst.writeUInt16BE(NoLooping, 8);
    }
    inst.writeUInt16BE(NoLooping, 14);

    chunks.push(chunk("INST", inst), chunk("SSND", ssnd));

    const body = Buffer.concat([Buffer.from("AIFF", "latin1"), ...chunks]);
    return chunk("FORM", body);
}

function writeFile(path, points, sampleRate, loop = null) {
    fs.writeFileSync(path, build(points, sampleRate, loop));
}

module.exports = {
    build: build,
    writeFile: writeFile
};
