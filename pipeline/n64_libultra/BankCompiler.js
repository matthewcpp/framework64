const Aifc = require("./Aifc");
const InsFile = require("./InsFile");

const fs = require("fs");
const path = require("path");

const BankFileRevision = 0x4231; // "B1"
const AdpcmWaveType = 0;
const Alignment = 8;

// Default values for omitted properties, from the SGI / PC ic documentation
const EnvelopeDefaults = {attackTime: 0, attackVolume: 127, decayTime: 0, decayVolume: 127, releaseTime: 0, releaseVolume: 0};
const KeymapDefaults = {velocityMin: 1, velocityMax: 127, keyMin: 0, keyMax: 127, keyBase: 60, detune: 0};
const SoundDefaults = {volume: 127, pan: 64};
const InstrumentDefaults = {
    volume: 127, pan: 64, priority: 5, bendRange: 200,
    tremoloType: 0, tremoloRate: 0, tremoloDepth: 0, tremoloDelay: 0,
    vibratoType: 0, vibratoRate: 0, vibratoDepth: 0, vibratoDelay: 0
};
const BankDefaults = {sampleRate: 44100};

// The SGI instrument bank files spell the tremolo properties as "tremelo"
const PropertyAliases = {tremeloType: "tremoloType", tremeloRate: "tremoloRate", tremeloDepth: "tremoloDepth", tremeloDelay: "tremoloDelay"};

/**
 * Compiles an SGI .ins instrument bank into the libultra .ctl (bank control data) and .tbl (sample data) formats.
 * This replaces the ic tool and produces output identical to the PC version of ic:
 * objects are written in the order they are defined in the .ins file, each sound is preceded by its ADPCM book, loop
 * and wavetable, and all objects and samples are aligned to 8 bytes.  Sounds using the same sample file share a
 * single wavetable.
 *
 * Note that keymaps are always taken from the .ins file, the INST chunk of the sample files is ignored.
 */
class BankCompiler {
    _sampleDirectory;
    _ctl = new ByteWriter();
    _tbl = new ByteWriter();
    /** offset of each written object, keyed by type then name */
    _offsets = {envelope: new Map(), keymap: new Map(), sound: new Map(), instrument: new Map()};
    /** wavetable offset for each sample file */
    _wavetables = new Map();

    /** @param sampleDirectory directory which sample paths in the .ins file are relative to */
    constructor(sampleDirectory) {
        this._sampleDirectory = sampleDirectory;
    }

    /** Compiles an .ins file, returns {ctl, tbl} buffers.  Sample paths are relative to the sample directory */
    static compileFile(insPath, sampleDirectory = path.dirname(insPath)) {
        return new BankCompiler(sampleDirectory).compile(InsFile.load(insPath));
    }

    /** Compiles an .ins file and writes <outputPrefix>.ctl and <outputPrefix>.tbl */
    static compileToFiles(insPath, outputPrefix, sampleDirectory = path.dirname(insPath)) {
        const result = BankCompiler.compileFile(insPath, sampleDirectory);
        fs.writeFileSync(`${outputPrefix}.ctl`, result.ctl);
        fs.writeFileSync(`${outputPrefix}.tbl`, result.tbl);
        return result;
    }

    compile(insFile) {
        const banks = insFile.objects.filter(object => object.type === "bank");

        // ALBankFile header: revision, bank count and an array of bank offsets which are filled in below
        this._ctl.writeInt16(BankFileRevision);
        this._ctl.writeInt16(banks.length);
        const bankArrayOffset = this._ctl.reserve(4 * banks.length);

        let bankIndex = 0;
        for (const object of insFile.objects) {
            switch (object.type) {
                case "envelope":
                    this._writeEnvelope(object);
                    break;
                case "keymap":
                    this._writeKeymap(object);
                    break;
                case "sound":
                    this._writeSound(object);
                    break;
                case "instrument":
                    this._writeInstrument(object);
                    break;
                case "bank":
                    this._ctl.setInt32(bankArrayOffset + 4 * bankIndex++, this._writeBank(object));
                    break;
                default:
                    throw new Error(`Unknown object type '${object.type}' for object ${object.name}`);
            }
        }

        this._ctl.align(Alignment);

        return {ctl: this._ctl.toBuffer(), tbl: this._tbl.toBuffer()};
    }

    /** Collects the numeric properties of an object, applying defaults and validating property names */
    static _properties(object, defaults, referenceKeys = []) {
        const properties = Object.assign({}, defaults);

        for (const statement of object.statements) {
            const key = Object.hasOwn(PropertyAliases, statement.key) ? PropertyAliases[statement.key] : statement.key;

            if (!Object.hasOwn(defaults, key) && !referenceKeys.includes(key)) {
                throw new Error(`Unknown property '${statement.key}' in ${object.type} ${object.name}`);
            }

            if (referenceKeys.includes(key)) {
                continue;
            }

            if (typeof statement.value !== "number") {
                throw new Error(`Property '${statement.key}' in ${object.type} ${object.name} must be a number`);
            }

            properties[key] = statement.value;
        }

        return properties;
    }

    _reference(type, name, object) {
        if (!this._offsets[type].has(name)) {
            throw new Error(`${object.type} ${object.name} references ${type} ${name} which has not been defined`);
        }

        return this._offsets[type].get(name);
    }

    _beginObject(object) {
        this._ctl.align(Alignment);
        this._offsets[object.type].set(object.name, this._ctl.offset);
    }

    // ALEnvelope: s32 attackTime, s32 decayTime, s32 releaseTime, u8 attackVolume, u8 decayVolume
    _writeEnvelope(object) {
        const envelope = BankCompiler._properties(object, EnvelopeDefaults);

        this._beginObject(object);
        this._ctl.writeInt32(envelope.attackTime);
        this._ctl.writeInt32(envelope.decayTime);
        this._ctl.writeInt32(envelope.releaseTime);
        this._ctl.writeUInt8(envelope.attackVolume);
        this._ctl.writeUInt8(envelope.decayVolume);
    }

    // ALKeyMap: u8 velocityMin, u8 velocityMax, u8 keyMin, u8 keyMax, u8 keyBase, s8 detune
    _writeKeymap(object) {
        const keymap = BankCompiler._properties(object, KeymapDefaults);

        this._beginObject(object);
        this._ctl.writeUInt8(keymap.velocityMin);
        this._ctl.writeUInt8(keymap.velocityMax);
        this._ctl.writeUInt8(keymap.keyMin);
        this._ctl.writeUInt8(keymap.keyMax);
        this._ctl.writeUInt8(keymap.keyBase);
        this._ctl.writeInt8(keymap.detune);
    }

    // ALSound: s32 envelope, s32 keyMap, s32 wavetable, u8 samplePan, u8 sampleVolume, u8 flags
    _writeSound(object) {
        const sound = BankCompiler._properties(object, Object.assign({loopCount: null}, SoundDefaults), ["use", "envelope", "keymap"]);
        const statement = key => object.statements.find(s => s.key === key);

        for (const required of ["use", "envelope", "keymap"]) {
            if (!statement(required)) {
                throw new Error(`sound ${object.name} does not specify ${required}`);
            }
        }

        const envelopeOffset = this._reference("envelope", statement("envelope").value, object);
        const keymapOffset = this._reference("keymap", statement("keymap").value, object);
        const wavetableOffset = this._writeWavetable(statement("use").value, sound.loopCount);

        this._beginObject(object);
        this._ctl.writeInt32(envelopeOffset);
        this._ctl.writeInt32(keymapOffset);
        this._ctl.writeInt32(wavetableOffset);
        this._ctl.writeUInt8(sound.pan);
        this._ctl.writeUInt8(sound.volume);
        this._ctl.writeUInt8(0); // flags
    }

    /** Writes the book, loop and wavetable for a sample file the first time it is used.  Returns the wavetable offset */
    _writeWavetable(samplePath, loopCount) {
        if (this._wavetables.has(samplePath)) {
            return this._wavetables.get(samplePath);
        }

        // the PC version of ic accepts both '/' and '\' as path separators
        const aifc = Aifc.load(path.join(this._sampleDirectory, ...samplePath.split(/[\\/]/)));

        // ALADPCMBook: s32 order, s32 npredictors, s16 book[order * npredictors * 8]
        this._ctl.align(Alignment);
        const bookOffset = this._ctl.offset;
        this._ctl.writeInt32(aifc.book.order);
        this._ctl.writeInt32(aifc.book.predictorCount);
        this._ctl.writeBytes(aifc.book.data);

        // ALADPCMloop: u32 start, u32 end, u32 count, s16 state[16]
        let loopOffset = 0;
        if (aifc.loops.length > 0) {
            const loop = aifc.loops[0];
            let count = loop.count;
            if (loopCount !== null) {
                // a loop count of 0 in the .ins file means loop forever
                count = loopCount === 0 ? 0xffffffff : loopCount;
            }

            this._ctl.align(Alignment);
            loopOffset = this._ctl.offset;
            this._ctl.writeUInt32(loop.start);
            this._ctl.writeUInt32(loop.end);
            this._ctl.writeUInt32(count);
            this._ctl.writeBytes(loop.state);
        }

        // sample data is appended to the table file, aligned to 8 bytes
        const base = this._tbl.offset;
        this._tbl.writeBytes(aifc.soundData);
        this._tbl.align(Alignment);

        // ALWaveTable: s32 base, s32 len, u8 type, u8 flags, ALADPCMWaveInfo {s32 loop, s32 book}
        this._ctl.align(Alignment);
        const wavetableOffset = this._ctl.offset;
        this._ctl.writeInt32(base);
        this._ctl.writeInt32(aifc.soundData.length);
        this._ctl.writeUInt8(AdpcmWaveType);
        this._ctl.writeUInt8(0); // flags
        this._ctl.align(4);
        this._ctl.writeInt32(loopOffset);
        this._ctl.writeInt32(bookOffset);

        this._wavetables.set(samplePath, wavetableOffset);
        return wavetableOffset;
    }

    // ALInstrument: u8 volume, u8 pan, u8 priority, u8 flags, u8 tremType, u8 tremRate, u8 tremDepth, u8 tremDelay,
    // u8 vibType, u8 vibRate, u8 vibDepth, u8 vibDelay, s16 bendRange, s16 soundCount, s32 soundArray[soundCount]
    _writeInstrument(object) {
        const instrument = BankCompiler._properties(object, InstrumentDefaults, ["sound"]);
        const soundOffsets = object.statements.filter(s => s.key === "sound").map(s => this._reference("sound", s.value, object));

        this._beginObject(object);
        this._ctl.writeUInt8(instrument.volume);
        this._ctl.writeUInt8(instrument.pan);
        this._ctl.writeUInt8(instrument.priority);
        this._ctl.writeUInt8(0); // flags
        this._ctl.writeUInt8(instrument.tremoloType);
        this._ctl.writeUInt8(instrument.tremoloRate);
        this._ctl.writeUInt8(instrument.tremoloDepth);
        this._ctl.writeUInt8(instrument.tremoloDelay);
        this._ctl.writeUInt8(instrument.vibratoType);
        this._ctl.writeUInt8(instrument.vibratoRate);
        this._ctl.writeUInt8(instrument.vibratoDepth);
        this._ctl.writeUInt8(instrument.vibratoDelay);
        this._ctl.writeInt16(instrument.bendRange);
        this._ctl.writeInt16(soundOffsets.length);

        for (const soundOffset of soundOffsets) {
            this._ctl.writeInt32(soundOffset);
        }
    }

    // ALBank: s16 instCount, u8 flags, u8 pad, s32 sampleRate, s32 percussion, s32 instArray[instCount]
    _writeBank(object) {
        const bank = BankCompiler._properties(object, BankDefaults, ["instrument", "percussionDefault"]);
        const instruments = [];
        let percussionOffset = 0;

        for (const statement of object.statements) {
            if (statement.key === "instrument") {
                if (statement.index === null) {
                    throw new Error(`bank ${object.name}: instrument statements must specify a program number`);
                }
                instruments[statement.index] = this._reference("instrument", statement.value, object);
            }
            else if (statement.key === "percussionDefault") {
                percussionOffset = this._reference("instrument", statement.value, object);
            }
        }

        this._ctl.align(Alignment);
        const bankOffset = this._ctl.offset;
        this._ctl.writeInt16(instruments.length);
        this._ctl.writeUInt8(0); // flags
        this._ctl.writeUInt8(0); // pad
        this._ctl.writeInt32(bank.sampleRate);
        this._ctl.writeInt32(percussionOffset);

        for (let i = 0; i < instruments.length; i++) {
            this._ctl.writeInt32(instruments[i] ?? 0);
        }

        return bankOffset;
    }
}

/** Growable big endian byte buffer */
class ByteWriter {
    _buffer = Buffer.alloc(4096);
    offset = 0;

    _ensure(size) {
        if (this.offset + size > this._buffer.length) {
            const buffer = Buffer.alloc(Math.max(this._buffer.length * 2, this.offset + size));
            this._buffer.copy(buffer);
            this._buffer = buffer;
        }
    }

    writeUInt8(value) { this._ensure(1); this.offset = this._buffer.writeUInt8(value, this.offset); }
    writeInt8(value) { this._ensure(1); this.offset = this._buffer.writeInt8(value, this.offset); }
    writeInt16(value) { this._ensure(2); this.offset = this._buffer.writeInt16BE(value, this.offset); }
    writeInt32(value) { this._ensure(4); this.offset = this._buffer.writeInt32BE(value, this.offset); }
    writeUInt32(value) { this._ensure(4); this.offset = this._buffer.writeUInt32BE(value, this.offset); }
    setInt32(offset, value) { this._buffer.writeInt32BE(value, offset); }

    writeBytes(bytes) {
        this._ensure(bytes.length);
        bytes.copy(this._buffer, this.offset);
        this.offset += bytes.length;
    }

    /** Reserves zero filled space, returns its offset */
    reserve(size) {
        this._ensure(size);
        const start = this.offset;
        this.offset += size;
        return start;
    }

    /** Pads with zeros to the next multiple of alignment */
    align(alignment) {
        this.reserve((alignment - (this.offset % alignment)) % alignment);
    }

    toBuffer() {
        return Buffer.from(this._buffer.subarray(0, this.offset));
    }
}

module.exports = BankCompiler;
