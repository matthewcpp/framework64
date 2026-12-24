// Builds small SoundFont 2 files for tests.
//
// A description has the form:
//   {
//     version: [major, minor],                       default [2, 1]
//     info: {INAM: "name", ...},                     INFO strings, INAM defaults to "Test"
//     samples: [{name, data, sampleRate, originalPitch, pitchCorrection, loopStart, loopEnd, sampleLink, sampleType,
//                header}],                           data is an array of sample points, loop points are relative to
//                                                    the sample's first point, header overrides the written header values
//     instruments: [{name, zones: [zone]}],
//     presets: [{name, bank, program, zones: [zone]}],
//     chunks: {id: Buffer or null}                   replaces (or with null, omits) a pdta chunk
//   }
// A zone is a list of [operator, amount] generators written in order.  keyRange and velRange amounts are {lo, hi}, all
// others are numbers.  A global zone is simply a first zone without the instrument or sampleID generator.

const Sf2File = require("../../n64_libultra/Sf2File");

const { Generator } = Sf2File;

// the specification requires at least 46 zero sample points after each sample
const SamplePadding = 46;

function chunk(id, data) {
    const header = Buffer.alloc(8);
    header.write(id, 0, "latin1");
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length & 1)]);
}

function list(type, chunks) {
    return chunk("LIST", Buffer.concat([Buffer.from(type, "latin1"), ...chunks]));
}

function name(value) {
    const data = Buffer.alloc(20);
    data.write(value.substring(0, 20), 0, "latin1");
    return data;
}

function generatorRecord(operator, amount) {
    const record = Buffer.alloc(4);
    record.writeUInt16LE(operator, 0);

    if (operator === Generator.keyRange || operator === Generator.velRange) {
        record.writeUInt8(amount.lo, 2);
        record.writeUInt8(amount.hi, 3);
    }
    else if (operator === Generator.instrument || operator === Generator.sampleID) {
        record.writeUInt16LE(amount, 2);
    }
    else {
        record.writeInt16LE(amount, 2);
    }

    return record;
}

/** Returns the bag, modulator and generator chunk data for a list of zone owners */
function zoneChunks(owners) {
    const bags = [];
    const generators = [];

    for (const owner of owners) {
        for (const zone of owner.zones) {
            const bag = Buffer.alloc(4);
            bag.writeUInt16LE(generators.length, 0);
            bags.push(bag);
            generators.push(...zone.map(([operator, amount]) => generatorRecord(operator, amount)));
        }
    }

    const terminalBag = Buffer.alloc(4);
    terminalBag.writeUInt16LE(generators.length, 0);

    return {
        bags: Buffer.concat([...bags, terminalBag]),
        modulators: Buffer.alloc(10),
        generators: Buffer.concat([...generators, Buffer.alloc(4)])
    };
}

function build(description) {
    const samples = description.samples ?? [];
    const instruments = description.instruments ?? [];
    const presets = description.presets ?? [];
    const [major, minor] = description.version ?? [2, 1];

    const version = Buffer.alloc(4);
    version.writeUInt16LE(major, 0);
    version.writeUInt16LE(minor, 2);
    const infoStrings = {INAM: "Test", ...description.info};
    const info = [chunk("ifil", version), ...Object.entries(infoStrings).map(([id, value]) => chunk(id, Buffer.from(value + "\0", "latin1")))];

    const sampleData = [];
    const sampleHeaders = [];
    let position = 0;

    for (const sample of samples) {
        const data = Buffer.alloc((sample.data.length + SamplePadding) * 2);
        sample.data.forEach((point, index) => data.writeInt16LE(point, index * 2));
        sampleData.push(data);

        const header = {
            start: position,
            end: position + sample.data.length,
            loopStart: position + (sample.loopStart ?? 0),
            loopEnd: position + (sample.loopEnd ?? sample.data.length),
            sampleRate: sample.sampleRate ?? 44100,
            originalPitch: sample.originalPitch ?? 60,
            pitchCorrection: sample.pitchCorrection ?? 0,
            sampleLink: sample.sampleLink ?? 0,
            sampleType: sample.sampleType ?? Sf2File.SampleType.mono,
            ...sample.header
        };
        position += sample.data.length + SamplePadding;

        const record = Buffer.alloc(46);
        name(sample.name).copy(record, 0);
        record.writeUInt32LE(header.start, 20);
        record.writeUInt32LE(header.end, 24);
        record.writeUInt32LE(header.loopStart, 28);
        record.writeUInt32LE(header.loopEnd, 32);
        record.writeUInt32LE(header.sampleRate, 36);
        record.writeUInt8(header.originalPitch, 40);
        record.writeInt8(header.pitchCorrection, 41);
        record.writeUInt16LE(header.sampleLink, 42);
        record.writeUInt16LE(header.sampleType, 44);
        sampleHeaders.push(record);
    }

    const instrumentZones = zoneChunks(instruments);
    const instrumentHeaders = [];
    let bagIndex = 0;
    for (const instrument of [...instruments, {name: "EOI", zones: []}]) {
        const record = Buffer.alloc(22);
        name(instrument.name).copy(record, 0);
        record.writeUInt16LE(bagIndex, 20);
        instrumentHeaders.push(record);
        bagIndex += instrument.zones.length;
    }

    const presetZones = zoneChunks(presets);
    const presetHeaders = [];
    bagIndex = 0;
    for (const preset of [...presets, {name: "EOP", zones: []}]) {
        const record = Buffer.alloc(38);
        name(preset.name).copy(record, 0);
        record.writeUInt16LE(preset.program ?? 0, 20);
        record.writeUInt16LE(preset.bank ?? 0, 22);
        record.writeUInt16LE(bagIndex, 24);
        presetHeaders.push(record);
        bagIndex += preset.zones.length;
    }

    const pdta = {
        phdr: Buffer.concat(presetHeaders),
        pbag: presetZones.bags,
        pmod: presetZones.modulators,
        pgen: presetZones.generators,
        inst: Buffer.concat(instrumentHeaders),
        ibag: instrumentZones.bags,
        imod: instrumentZones.modulators,
        igen: instrumentZones.generators,
        shdr: Buffer.concat([...sampleHeaders, name("EOS"), Buffer.alloc(26)]),
        ...description.chunks
    };

    const body = Buffer.concat([
        Buffer.from("sfbk", "latin1"),
        list("INFO", info),
        list("sdta", [chunk("smpl", Buffer.concat(sampleData))]),
        list("pdta", Object.entries(pdta).filter(([, data]) => data !== null).map(([id, data]) => chunk(id, data)))
    ]);

    return chunk("RIFF", body);
}

module.exports = {
    build: build
};
