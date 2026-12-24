const fs = require("fs");
const path = require("path");

const SequenceFileRevision = 0x5331; // "S1"
const Alignment = 8;

/**
 * Writes a libultra sequence bank (ALSeqFile) containing compressed sequence files produced by midicomp.
 * This replaces the SBC tool and produces output identical to the PC version of SBC:
 *   - header: s16 revision, s16 sequence count, then {s32 offset, s32 length} for each sequence
 *   - the header is padded to 8 bytes with 0xff
 *   - each sequence is padded to 8 bytes with zeros, and the recorded length includes the padding
 *
 * Note: the reference files used to verify this did not contain a sequence whose size was already a multiple of
 * 8 bytes, these are written without padding.
 *
 * options.maxSequenceSize rejects sequences whose padded size exceeds it.
 */
class SequenceBank {
    static writeFile(destPath, sequencePaths, options = {}) {
        const sequences = sequencePaths.map(sequencePath => fs.readFileSync(sequencePath));
        const names = sequencePaths.map(sequencePath => path.basename(sequencePath));
        fs.writeFileSync(destPath, SequenceBank.create(sequences, Object.assign({names: names}, options)));
    }

    /**
     * Returns a Buffer containing a sequence bank built from the supplied sequence data buffers.
     * options.names may supply names for the sequences, used in error messages.
     */
    static create(sequences, options = {}) {
        if (options.maxSequenceSize !== undefined) {
            sequences.forEach((sequence, index) => {
                const paddedSize = SequenceBank._align(sequence.length);

                if (paddedSize > options.maxSequenceSize) {
                    const name = options.names ? options.names[index] : `sequence ${index}`;
                    throw new Error(`${name} is ${paddedSize} bytes when compressed, the maximum sequence size is ${options.maxSequenceSize} bytes`);
                }
            });
        }

        const headerSize = 4 + 8 * sequences.length;
        const paddedHeaderSize = SequenceBank._align(headerSize);
        const header = Buffer.alloc(paddedHeaderSize, 0xff);

        header.writeInt16BE(SequenceFileRevision, 0);
        header.writeInt16BE(sequences.length, 2);

        const buffers = [header];
        let offset = paddedHeaderSize;

        sequences.forEach((sequence, index) => {
            const paddedSize = SequenceBank._align(sequence.length);
            header.writeInt32BE(offset, 4 + index * 8);
            header.writeInt32BE(paddedSize, 8 + index * 8);

            buffers.push(sequence, Buffer.alloc(paddedSize - sequence.length));
            offset += paddedSize;
        });

        return Buffer.concat(buffers);
    }

    static _align(size) {
        return Math.ceil(size / Alignment) * Alignment;
    }
}

module.exports = SequenceBank;
