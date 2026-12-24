const fs = require("fs");

/**
 * Reads the parts of a VADPCM compressed AIFC file (as produced by vadpcm_enc) needed to build an instrument bank:
 * the compressed sound data, the ADPCM codebook and any loops.
 */
class Aifc {
    /** VADPCM compressed sound data from the SSND chunk */
    soundData = null;
    /** {order, predictorCount, data: Buffer of big endian s16 book entries} */
    book = null;
    /** Array of {start, end, count, state: Buffer of 16 big endian s16 values} */
    loops = [];

    static load(path) {
        try {
            return Aifc.parse(fs.readFileSync(path));
        }
        catch (e) {
            throw new Error(`Error reading AIFC file ${path}: ${e.message}`);
        }
    }

    static parse(buffer) {
        if (buffer.toString("latin1", 0, 4) !== "FORM" || buffer.toString("latin1", 8, 12) !== "AIFC") {
            throw new Error("Not an AIFC file");
        }

        const aifc = new Aifc();

        for (let offset = 12; offset + 8 <= buffer.length;) {
            const chunkId = buffer.toString("latin1", offset, offset + 4);
            const chunkSize = buffer.readUInt32BE(offset + 4);
            const chunk = buffer.subarray(offset + 8, offset + 8 + chunkSize);

            if (chunkId === "SSND") {
                // SSND begins with offset and block size fields which precede the sound data
                aifc.soundData = chunk.subarray(8 + chunk.readUInt32BE(0));
            }
            else if (chunkId === "APPL") {
                aifc._parseApplicationChunk(chunk);
            }

            // chunks are padded to an even size
            offset += 8 + chunkSize + (chunkSize & 1);
        }

        if (aifc.soundData === null) {
            throw new Error("AIFC file does not contain a SSND chunk");
        }

        if (aifc.book === null) {
            throw new Error("AIFC file does not contain a VADPCMCODES chunk.  Only VADPCM compressed files are supported");
        }

        return aifc;
    }

    _parseApplicationChunk(chunk) {
        if (chunk.toString("latin1", 0, 4) !== "stoc") {
            return;
        }

        // the chunk name is a pascal string, padded so that the following data is aligned to an even offset
        const nameLength = chunk[4];
        const name = chunk.toString("latin1", 5, 5 + nameLength);
        let offset = 5 + nameLength;
        offset += offset & 1;

        // the first field following the name is a version number
        offset += 2;

        if (name === "VADPCMCODES") {
            const order = chunk.readUInt16BE(offset);
            const predictorCount = chunk.readUInt16BE(offset + 2);
            const bookSize = order * predictorCount * 8 * 2;
            this.book = {
                order: order,
                predictorCount: predictorCount,
                data: chunk.subarray(offset + 4, offset + 4 + bookSize)
            };
        }
        else if (name === "VADPCMLOOPS") {
            const loopCount = chunk.readUInt16BE(offset);
            offset += 2;

            for (let i = 0; i < loopCount; i++) {
                this.loops.push({
                    start: chunk.readUInt32BE(offset),
                    end: chunk.readUInt32BE(offset + 4),
                    count: chunk.readUInt32BE(offset + 8),
                    state: chunk.subarray(offset + 12, offset + 44)
                });
                offset += 44;
            }
        }
    }
}

module.exports = Aifc;
