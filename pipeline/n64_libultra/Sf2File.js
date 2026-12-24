const fs = require("fs");

/**
 * SoundFont 2 generator operators (SoundFont 2.04 specification, section 8.1.2).  Generators that are not listed are
 * unused or reserved.
 */
const Generator = {
    startAddrsOffset: 0,
    endAddrsOffset: 1,
    startloopAddrsOffset: 2,
    endloopAddrsOffset: 3,
    startAddrsCoarseOffset: 4,
    modLfoToPitch: 5,
    vibLfoToPitch: 6,
    modEnvToPitch: 7,
    initialFilterFc: 8,
    initialFilterQ: 9,
    modLfoToFilterFc: 10,
    modEnvToFilterFc: 11,
    endAddrsCoarseOffset: 12,
    modLfoToVolume: 13,
    chorusEffectsSend: 15,
    reverbEffectsSend: 16,
    pan: 17,
    delayModLFO: 21,
    freqModLFO: 22,
    delayVibLFO: 23,
    freqVibLFO: 24,
    delayModEnv: 25,
    attackModEnv: 26,
    holdModEnv: 27,
    decayModEnv: 28,
    sustainModEnv: 29,
    releaseModEnv: 30,
    keynumToModEnvHold: 31,
    keynumToModEnvDecay: 32,
    delayVolEnv: 33,
    attackVolEnv: 34,
    holdVolEnv: 35,
    decayVolEnv: 36,
    sustainVolEnv: 37,
    releaseVolEnv: 38,
    keynumToVolEnvHold: 39,
    keynumToVolEnvDecay: 40,
    instrument: 41,
    keyRange: 43,
    velRange: 44,
    startloopAddrsCoarseOffset: 45,
    keynum: 46,
    velocity: 47,
    initialAttenuation: 48,
    endloopAddrsCoarseOffset: 50,
    coarseTune: 51,
    fineTune: 52,
    sampleID: 53,
    sampleModes: 54,
    scaleTuning: 56,
    exclusiveClass: 57,
    overridingRootKey: 58
};

/** Sample header sampleType values, ROM may be combined with the others */
const SampleType = {
    mono: 1,
    right: 2,
    left: 4,
    linked: 8,
    rom: 0x8000
};

// sizes of the pdta records, including fixed length names
const RecordSize = {phdr: 38, pbag: 4, pmod: 10, pgen: 4, inst: 22, ibag: 4, imod: 10, igen: 4, shdr: 46};

/** Reads a fixed length, zero terminated name */
function readName(data, offset) {
    const bytes = data.subarray(offset, offset + 20);
    const end = bytes.indexOf(0);
    return bytes.toString("latin1", 0, end === -1 ? bytes.length : end).trim();
}

/**
 * Reads a SoundFont 2 file.  Only the preset, instrument and sample header data is held in memory.  The location of the
 * sample data is recorded, and sample points are read from the file on request by readSamples and readPoints, so that large
 * SoundFonts are never loaded completely.
 *
 * Zones have the form {generators, keyRange, velRange}.  generators is a Map from generator operator to its amount, a
 * signed 16 bit value, except for instrument and sampleID (unsigned indices) and keyRange and velRange ({lo, hi}).
 * keyRange and velRange are also available directly, and are null when the zone does not set them.
 * Presets and instruments have an optional globalZone (null if not present) and a list of zones.  Preset zones refer
 * to an instrument with the instrument generator, and instrument zones refer to a sample with the sampleID generator.
 * Generators are not combined or interpreted here.
 */
class Sf2File {
    path;
    /** {version: {major, minor}, name, copyright, comment, engineer}.  Missing optional values are empty strings */
    info;
    /** [{name, bank, program, globalZone, zones}], in file order */
    presets;
    /** [{name, globalZone, zones}], indexed by the instrument generator */
    instruments;
    /** [{name, start, end, loopStart, loopEnd, sampleRate, originalPitch, pitchCorrection, sampleLink, sampleType}], indexed by sampleID */
    samples;

    /** byte offset of the smpl chunk data in the file */
    _sampleDataOffset;
    /** number of 16 bit sample points in the smpl chunk */
    _sampleDataLength;

    static load(path) {
        const sf2 = new Sf2File();
        sf2.path = path;

        const file = fs.openSync(path, "r");
        try {
            sf2._read(file);
        }
        finally {
            fs.closeSync(file);
        }

        return sf2;
    }

    /**
     * Returns the sample points of a sample from samples, from its start (inclusive) to its end (exclusive) as an
     * Int16Array.  Sample points are read from the file when called.
     */
    readSamples(sample) {
        if (sample.sampleType & SampleType.rom) {
            throw new Error(`${this.path}: sample ${sample.name} is stored in ROM, which is not supported`);
        }

        return this.readPoints(sample.start, sample.end);
    }

    /** Returns the sample points from start (inclusive) to end (exclusive) of the sample data as an Int16Array */
    readPoints(start, end) {
        if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= this._sampleDataLength)) {
            throw new Error(`${this.path}: sample point range ${start}-${end} is outside the sample data (${this._sampleDataLength} points)`);
        }

        const count = end - start;
        const data = Buffer.alloc(count * 2);
        const file = fs.openSync(this.path, "r");

        try {
            const bytesRead = fs.readSync(file, data, 0, data.length, this._sampleDataOffset + start * 2);
            if (bytesRead !== data.length) {
                throw new Error(`${this.path}: unexpected end of file reading sample points ${start}-${end}`);
            }
        }
        finally {
            fs.closeSync(file);
        }

        const points = new Int16Array(count);
        for (let i = 0; i < count; i++) {
            points[i] = data.readInt16LE(i * 2);
        }

        return points;
    }

    _error(message) {
        return new Error(`${this.path}: ${message}`);
    }

    _read(file) {
        const fileSize = fs.fstatSync(file).size;
        const header = this._readBytes(file, 0, 12);

        if (header.length < 12 || header.toString("latin1", 0, 4) !== "RIFF" || header.toString("latin1", 8, 12) !== "sfbk") {
            throw this._error("not an SF2 file (missing the RIFF sfbk header)");
        }

        const riffEnd = Math.min(fileSize, 8 + header.readUInt32LE(4));
        const lists = {};

        for (const chunk of this._chunks(file, 12, riffEnd)) {
            if (chunk.id === "LIST" && chunk.size >= 4) {
                const type = this._readBytes(file, chunk.offset, 4).toString("latin1");
                lists[type] = {offset: chunk.offset + 4, end: chunk.offset + chunk.size};
            }
        }

        for (const type of ["INFO", "sdta", "pdta"]) {
            if (!lists[type]) {
                throw this._error(`missing the ${type} list`);
            }
        }

        this._readInfo(file, lists.INFO);
        this._readSampleDataLocation(file, lists.sdta);
        this._readPresetData(file, lists.pdta);
    }

    _readBytes(file, offset, length) {
        const data = Buffer.alloc(length);
        const bytesRead = fs.readSync(file, data, 0, length, offset);
        return data.subarray(0, bytesRead);
    }

    /** Returns the RIFF chunks between offset and end as [{id, offset, size}], where offset is the start of the chunk data */
    _chunks(file, offset, end) {
        const chunks = [];

        while (offset + 8 <= end) {
            const header = this._readBytes(file, offset, 8);
            const chunk = {id: header.toString("latin1", 0, 4), offset: offset + 8, size: header.readUInt32LE(4)};

            if (chunk.offset + chunk.size > end) {
                throw this._error(`chunk ${chunk.id} extends past the end of its list`);
            }

            chunks.push(chunk);
            // chunks are padded to an even size
            offset = chunk.offset + chunk.size + (chunk.size & 1);
        }

        return chunks;
    }

    _readInfo(file, list) {
        const strings = {};
        let version = null;

        for (const chunk of this._chunks(file, list.offset, list.end)) {
            const data = this._readBytes(file, chunk.offset, chunk.size);

            if (chunk.id === "ifil" && data.length >= 4) {
                version = {major: data.readUInt16LE(0), minor: data.readUInt16LE(2)};
            }
            else {
                const end = data.indexOf(0);
                strings[chunk.id] = data.toString("latin1", 0, end === -1 ? data.length : end);
            }
        }

        if (!version) {
            throw this._error("missing the ifil version chunk");
        }

        if (version.major === 3) {
            throw this._error(`SoundFont version ${version.major}.${version.minor} (SF3, compressed samples) is not supported, use an uncompressed SF2 file`);
        }

        if (version.major !== 2) {
            throw this._error(`unsupported SoundFont version ${version.major}.${version.minor}`);
        }

        this.info = {
            version: version,
            name: strings.INAM ?? "",
            copyright: strings.ICOP ?? "",
            comment: strings.ICMT ?? "",
            engineer: strings.IENG ?? ""
        };
    }

    _readSampleDataLocation(file, list) {
        // sm24 holds the low byte of 24 bit samples, it is ignored and the 16 bit samples in smpl are used
        const smpl = this._chunks(file, list.offset, list.end).find(chunk => chunk.id === "smpl");

        if (!smpl) {
            throw this._error("missing the smpl sample data chunk");
        }

        this._sampleDataOffset = smpl.offset;
        this._sampleDataLength = Math.floor(smpl.size / 2);
    }

    /** Returns the records of a pdta chunk, without its terminal record.  Throws if the chunk is missing or malformed */
    _records(chunks, id, file) {
        const chunk = chunks.find(c => c.id === id);

        if (!chunk) {
            throw this._error(`missing the ${id} chunk`);
        }

        const size = RecordSize[id];
        if (chunk.size % size !== 0 || chunk.size < size) {
            throw this._error(`${id} chunk size ${chunk.size} is not a positive multiple of its record size ${size}`);
        }

        const data = this._readBytes(file, chunk.offset, chunk.size);
        const records = [];

        for (let offset = 0; offset < data.length; offset += size) {
            records.push(data.subarray(offset, offset + size));
        }

        return records;
    }

    _readPresetData(file, list) {
        const chunks = this._chunks(file, list.offset, list.end);
        const records = {};

        for (const id of Object.keys(RecordSize)) {
            records[id] = this._records(chunks, id, file);
        }

        const sampleRecords = records.shdr.slice(0, -1);
        this.samples = sampleRecords.map(record => this._readSampleHeader(record));

        const instrumentRecords = records.inst.map(record => ({name: readName(record, 0), bagIndex: record.readUInt16LE(20)}));
        this.instruments = this._readZoneOwners(instrumentRecords, records.ibag, records.igen, "instrument", Generator.sampleID, this.samples.length)
            .map(({name, globalZone, zones}) => ({name, globalZone, zones}));

        const presetRecords = records.phdr.map(record => ({
            name: readName(record, 0),
            program: record.readUInt16LE(20),
            bank: record.readUInt16LE(22),
            bagIndex: record.readUInt16LE(24)
        }));
        this.presets = this._readZoneOwners(presetRecords, records.pbag, records.pgen, "preset", Generator.instrument, this.instruments.length)
            .map(({name, bank, program, globalZone, zones}) => ({name, bank, program, globalZone, zones}));
    }

    _readSampleHeader(record) {
        const sample = {
            name: readName(record, 0),
            start: record.readUInt32LE(20),
            end: record.readUInt32LE(24),
            loopStart: record.readUInt32LE(28),
            loopEnd: record.readUInt32LE(32),
            sampleRate: record.readUInt32LE(36),
            originalPitch: record.readUInt8(40),
            pitchCorrection: record.readInt8(41),
            sampleLink: record.readUInt16LE(42),
            sampleType: record.readUInt16LE(44)
        };

        // ROM samples have no data in the file, they are only an error if a zone uses them (see readSamples)
        if (!(sample.sampleType & SampleType.rom) && (sample.start > sample.end || sample.end > this._sampleDataLength)) {
            throw this._error(`sample ${sample.name} range ${sample.start}-${sample.end} is outside the sample data (${this._sampleDataLength} points)`);
        }

        return sample;
    }

    /**
     * Reads the zones of presets or instruments.  owners are the header records including the terminal record, each
     * with a bagIndex.  terminalGenerator is the generator that ends a non-global zone (instrument or sampleID), and
     * its value must be less than targetCount.
     */
    _readZoneOwners(owners, bagRecords, genRecords, kind, terminalGenerator, targetCount) {
        const bags = bagRecords.map(record => record.readUInt16LE(0));

        for (let i = 1; i < owners.length; i++) {
            if (owners[i].bagIndex < owners[i - 1].bagIndex) {
                throw this._error(`${kind} ${owners[i - 1].name} has a decreasing zone index`);
            }
        }

        // the terminal record's index is the number of zones, and there is one more bag than zones
        if (owners[owners.length - 1].bagIndex !== bags.length - 1) {
            throw this._error(`${kind} zone count ${owners[owners.length - 1].bagIndex} does not match the ${bags.length - 1} zones in the file`);
        }

        for (let i = 1; i < bags.length; i++) {
            if (bags[i] < bags[i - 1]) {
                throw this._error(`${kind} zone ${i - 1} has a decreasing generator index`);
            }
        }

        if (bags[bags.length - 1] !== genRecords.length - 1) {
            throw this._error(`${kind} generator count ${bags[bags.length - 1]} does not match the ${genRecords.length - 1} generators in the file`);
        }

        return owners.slice(0, -1).map((owner, index) => {
            const zones = [];
            let globalZone = null;

            for (let bag = owner.bagIndex; bag < owners[index + 1].bagIndex; bag++) {
                const zone = this._readZone(genRecords, bags[bag], bags[bag + 1], terminalGenerator);

                if (zone.generators.has(terminalGenerator)) {
                    const target = zone.generators.get(terminalGenerator);
                    if (target >= targetCount) {
                        throw this._error(`${kind} ${owner.name} refers to ${kind === "preset" ? "instrument" : "sample"} ${target}, which does not exist`);
                    }
                    zones.push(zone);
                }
                // only the first zone can be a global zone, other zones without the terminal generator are ignored
                else if (bag === owner.bagIndex) {
                    globalZone = zone;
                }
            }

            return {...owner, globalZone, zones};
        });
    }

    _readZone(genRecords, start, end, terminalGenerator) {
        const generators = new Map();

        for (let i = start; i < end; i++) {
            const record = genRecords[i];
            const operator = record.readUInt16LE(0);

            if (operator === Generator.keyRange || operator === Generator.velRange) {
                generators.set(operator, {lo: record.readUInt8(2), hi: record.readUInt8(3)});
            }
            else if (operator === Generator.instrument || operator === Generator.sampleID) {
                generators.set(operator, record.readUInt16LE(2));
            }
            else {
                generators.set(operator, record.readInt16LE(2));
            }

            // generators after the terminal generator are ignored
            if (operator === terminalGenerator) {
                break;
            }
        }

        return {
            generators: generators,
            keyRange: generators.get(Generator.keyRange) ?? null,
            velRange: generators.get(Generator.velRange) ?? null
        };
    }
}

module.exports = Sf2File;
module.exports.Generator = Generator;
module.exports.SampleType = SampleType;
