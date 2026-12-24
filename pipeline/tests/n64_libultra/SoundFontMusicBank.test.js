// Verifies SoundFont music banks: the instrument bank built from a SoundFont, the sample cache, the warnings and size
// report, and the manifest options read by the music bank processor.  Samples are "encoded" by a fake encoder which
// writes AIFC files of the right size, so these tests run without the n64_libultra container.

const Aifc = require("../../n64_libultra/Aifc");
const AudioBankBuilder = require("../../n64_libultra/AudioBankBuilder");
const MusicBankProcessor = require("../../n64_libultra/MusicBankProcessor");
const Reference = require("./ReferenceData");
const Sf2File = require("../../n64_libultra/Sf2File");
const Sf2Samples = require("../../n64_libultra/Sf2Samples");
const Sf2Writer = require("./Sf2Writer");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { Generator } = Sf2File;

function tempDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "fw64_sf2_music_test_"));
}

/** Returns an APPL chunk holding a VADPCM application specific chunk, see Aifc */
function applicationChunk(name, data) {
    const header = Buffer.alloc(4 + 1 + name.length + ((1 + name.length) & 1) + 2);
    header.write("stoc", 0, "latin1");
    header.writeUInt8(name.length, 4);
    header.write(name, 5, "latin1");
    return chunk("APPL", Buffer.concat([header, data]));
}

function chunk(id, data) {
    const header = Buffer.alloc(8);
    header.write(id, 0, "latin1");
    header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length & 1)]);
}

/**
 * A stand in for Sf2Samples.encode: writes an AIFC file with a codebook, the prepared loop and 9 bytes of (silent)
 * VADPCM data per 16 prepared points, which BankCompiler compiles like a real encoded sample.
 */
async function fakeEncode(sf2, entry, aifcPath) {
    const {points, loop} = Sf2Samples.preparePoints(sf2, entry);
    const codes = Buffer.alloc(4 + 2 * 1 * 8 * 2);
    codes.writeUInt16BE(2, 0);
    codes.writeUInt16BE(1, 2);

    const chunks = [applicationChunk("VADPCMCODES", codes)];

    if (loop !== null) {
        const loops = Buffer.alloc(2 + 44);
        loops.writeUInt16BE(1, 0);
        loops.writeUInt32BE(loop.start, 2);
        loops.writeUInt32BE(loop.end, 6);
        loops.writeUInt32BE(0xffffffff, 10);
        chunks.push(applicationChunk("VADPCMLOOPS", loops));
    }

    chunks.push(chunk("SSND", Buffer.alloc(8 + Math.ceil(points.length / 16) * 9)));
    fs.writeFileSync(aifcPath, chunk("FORM", Buffer.concat([Buffer.from("AIFC", "latin1"), ...chunks])));
}

function sine(length, period) {
    return Array.from({length: length}, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * i / period)));
}

/**
 * Writes a SoundFont with a looped piano (program 0) with two layers, which produces a warning, an organ (program 19)
 * and a drum kit.  Returns its path.
 */
function writeSoundFont(directory) {
    const filePath = path.join(directory, "test.sf2");
    fs.writeFileSync(filePath, Sf2Writer.build({
        info: {INAM: "Test Font"},
        samples: [
            {name: "piano", data: sine(4000, 50), sampleRate: 44100, loopStart: 1000, loopEnd: 3000},
            {name: "piano layer", data: sine(4000, 50), sampleRate: 44100},
            {name: "organ", data: sine(2000, 64), sampleRate: 22050, loopStart: 500, loopEnd: 1500},
            {name: "kick", data: sine(1000, 20), sampleRate: 22050, originalPitch: 36}
        ],
        instruments: [
            {name: "piano", zones: [
                [[Generator.sampleModes, 1], [Generator.sampleID, 0]],
                [[Generator.initialAttenuation, 100], [Generator.sampleID, 1]]
            ]},
            {name: "organ", zones: [[[Generator.sampleModes, 1], [Generator.sampleID, 2]]]},
            {name: "kick", zones: [[[Generator.keyRange, {lo: 36, hi: 36}], [Generator.sampleID, 3]]]}
        ],
        presets: [
            {name: "Piano", bank: 0, program: 0, zones: [[[Generator.instrument, 0]]]},
            {name: "Organ", bank: 0, program: 19, zones: [[[Generator.instrument, 1]]]},
            {name: "Standard", bank: 128, program: 0, zones: [[[Generator.instrument, 2]]]}
        ]
    }));
    return filePath;
}

/** Writes a type 0 MIDI file: a program change on channel 1, then a note on channel 1 and a note on channel 10 */
function writeMidi(directory, program, note, drumNote) {
    const events = Buffer.from([
        0x00, 0xc0, program, 0x00, 0x90, note, 0x64, 0x00, 0x99, drumNote, 0x64,
        0x60, 0x80, note, 0x00, 0x00, 0x89, drumNote, 0x00, 0x00, 0xff, 0x2f, 0x00
    ]);
    const header = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, events.length]);
    const midiPath = path.join(directory, `song${program}.mid`);
    fs.writeFileSync(midiPath, Buffer.concat([header, events]));
    return midiPath;
}

/** Runs func with console.warn and console.log captured, returns {result, warnings, logs} */
async function captureConsole(func) {
    const warnings = [];
    const logs = [];
    const warn = console.warn;
    const log = console.log;
    console.warn = message => warnings.push(message);
    console.log = message => logs.push(message);

    try {
        return {result: await func(), warnings: warnings, logs: logs};
    }
    finally {
        console.warn = warn;
        console.log = log;
    }
}

test("a SoundFont instrument bank contains the instruments and samples the songs use", async () => {
    const directory = tempDirectory();
    const soundFont = {path: writeSoundFont(directory), cacheDirectory: tempDirectory(), encode: fakeEncode};
    const workDir = tempDirectory();

    const {result, warnings} = await captureConsole(() =>
        AudioBankBuilder.buildInstrumentBank([writeMidi(directory, 19, 60, 36)], "bank", workDir, null, {soundFont: soundFont}));
    assert.deepStrictEqual(warnings, []);

    // the organ and the drum kit, not the piano
    const ins = fs.readFileSync(path.join(workDir, "bank.ins"), "utf8");
    assert.deepStrictEqual([...ins.matchAll(/^instrument (\w+)$/gm)].map(m => m[1]), ["p019_Organ", "drums_Standard"]);
    assert.deepStrictEqual([...ins.matchAll(/use \("([^"]+)"\)/g)].map(m => m[1]).sort(), ["sf2_r22050_loop.aifc", "sf3_r22050.aifc"]);
    assert.deepStrictEqual(result.samples, {encoded: 2, cached: 0});

    // only the warnings of instruments in the bank are reported: the piano's layer reduction is not
    assert.deepStrictEqual(result.warnings, []);

    // the compiled bank refers to both samples, at the output rate the keymaps are tuned for
    const ctl = fs.readFileSync(result.ctlPath);
    assert.strictEqual(ctl.readUInt16BE(0), 0x4231);
    assert.strictEqual(Reference.ctlInstruments(ctl).filter(instrument => instrument !== null).length, 1);
    const sampleBytes = ["sf2_r22050_loop.aifc", "sf3_r22050.aifc"].map(file => Aifc.load(path.join(workDir, file)).soundData.length);
    assert.ok(fs.statSync(result.tblPath).size >= sampleBytes.reduce((a, b) => a + b, 0));
});

test("warnings of the instruments a bank uses are returned rather than printed", async () => {
    const directory = tempDirectory();
    const soundFont = {path: writeSoundFont(directory), cacheDirectory: tempDirectory(), encode: fakeEncode};

    const {result, warnings} = await captureConsole(() =>
        AudioBankBuilder.buildInstrumentBank([writeMidi(directory, 0, 60, 36)], "bank", tempDirectory(), null, {soundFont: soundFont}));

    assert.deepStrictEqual(result.warnings, ["Piano: up to 2 overlapping layers reduced to 1"]);
    assert.deepStrictEqual(warnings, []);
});

test("a second build reads the samples from the cache", async () => {
    const directory = tempDirectory();
    const soundFont = {path: writeSoundFont(directory), cacheDirectory: tempDirectory(), encode: fakeEncode};
    const midi = [writeMidi(directory, 19, 60, 36)];

    const first = await captureConsole(() => AudioBankBuilder.buildInstrumentBank(midi, "bank", tempDirectory(), null, {soundFont: soundFont}));
    const second = await captureConsole(() => AudioBankBuilder.buildInstrumentBank(midi, "bank", tempDirectory(), null, {soundFont: soundFont}));

    assert.ok(first.logs.includes("Encoding SoundFont samples, which are cached for later builds..."));
    assert.deepStrictEqual(second.result.samples, {encoded: 0, cached: 2});
    assert.ok(!second.logs.includes("Encoding SoundFont samples, which are cached for later builds..."));
    assert.ok(fs.readFileSync(first.result.ctlPath).equals(fs.readFileSync(second.result.ctlPath)));
    assert.ok(fs.readFileSync(first.result.tblPath).equals(fs.readFileSync(second.result.tblPath)));
});

test("maxSampleRate lowers the rate SoundFont samples are encoded at", async () => {
    const directory = tempDirectory();
    const soundFont = {path: writeSoundFont(directory), cacheDirectory: tempDirectory(), encode: fakeEncode, maxSampleRate: 16000};
    const workDir = tempDirectory();

    await captureConsole(() => AudioBankBuilder.buildInstrumentBank([writeMidi(directory, 19, 60, 36)], "bank", workDir, null, {soundFont: soundFont}));

    const ins = fs.readFileSync(path.join(workDir, "bank.ins"), "utf8");
    assert.deepStrictEqual([...ins.matchAll(/use \("([^"]+)"\)/g)].map(m => m[1]).sort(), ["sf2_r16000_loop.aifc", "sf3_r16000.aifc"]);
});

test("the size report lists the bank sizes and the sample data of each instrument", async () => {
    const directory = tempDirectory();
    const soundFont = {path: writeSoundFont(directory), cacheDirectory: tempDirectory(), encode: fakeEncode};
    const workDir = tempDirectory();

    const {result, logs} = await captureConsole(() =>
        AudioBankBuilder.buildInstrumentBank([writeMidi(directory, 19, 60, 36), writeMidi(directory, 0, 72, 36)], "bank", workDir, null, {soundFont: soundFont}));

    const size = file => Aifc.load(path.join(workDir, file)).soundData.length;
    const kb = bytes => `${(bytes / 1024).toFixed(1)} KB`;
    const pianoBytes = size("sf0_r32000_loop.aifc");
    const organBytes = size("sf2_r22050_loop.aifc");
    const kickBytes = size("sf3_r22050.aifc");

    assert.deepStrictEqual(result.report, [
        `Music bank bank: .ctl ${kb(fs.statSync(result.ctlPath).size)} (RAM), .tbl ${kb(fs.statSync(result.tblPath).size)} (ROM); 3 instruments, 3 sounds, 3 samples (3 encoded, 0 cached)`,
        ...[["p000_Piano", pianoBytes], ["p019_Organ", organBytes], ["drums_Standard", kickBytes]]
            .sort((a, b) => b[1] - a[1]).map(([name, bytes]) => `    ${name}: ${kb(bytes)}`)
    ]);
    // the report is returned for the report file, not printed
    assert.ok(result.report.every(line => !logs.includes(line)));
});

test("the report file contains the instrument source, size report and warnings", () => {
    const result = {report: ["Music bank bank: .ctl 1.0 KB (RAM), .tbl 2.0 KB (ROM); 1 instruments, 1 sounds, 1 samples", "    p000_Piano: 2.0 KB"],
                    warnings: ["Piano: up to 2 overlapping layers reduced to 1"]};

    assert.strictEqual(MusicBankProcessor.reportText({name: "bank", soundFont: "fonts/test.sf2"}, result), [
        "Music bank bank",
        "Instruments: SoundFont fonts/test.sf2",
        "",
        ...result.report,
        "",
        "Warnings (1):",
        "    Piano: up to 2 overlapping layers reduced to 1",
        ""
    ].join("\n"));

    const gm = MusicBankProcessor.reportText({name: "bank"}, {report: result.report, warnings: []});
    assert.match(gm, /^Instruments: N64 General MIDI bank$/m);
    assert.match(gm, /^Warnings: none$/m);
});

test("the music bank processor reads the SoundFont options", async () => {
    const assetDirectory = tempDirectory();
    fs.copyFileSync(writeSoundFont(tempDirectory()), path.join(assetDirectory, "font.sf2"));
    const cacheDirectory = tempDirectory();
    const processor = new MusicBankProcessor({assetDirectory: assetDirectory, cacheDirectory: cacheDirectory});

    const {result} = await captureConsole(() => processor._instrumentOptions({name: "bank", soundFont: "font.sf2", maxSampleRate: 22050, maxReleaseTime: 0.5}));
    assert.deepStrictEqual(result, {soundFont: {path: path.join(assetDirectory, "font.sf2"), cacheDirectory: cacheDirectory, maxSampleRate: 22050, maxReleaseTime: 0.5}});

    const defaults = await captureConsole(() => processor._instrumentOptions({name: "bank", soundFont: "font.sf2"}));
    assert.strictEqual(defaults.result.soundFont.maxSampleRate, null);
    assert.strictEqual(defaults.result.soundFont.maxReleaseTime, null);

    for (const maxReleaseTime of [0, -0.5, "0.5"]) {
        await assert.rejects(processor._instrumentOptions({name: "bank", soundFont: "font.sf2", maxReleaseTime: maxReleaseTime}), /maxReleaseTime must be a positive number of seconds/);
    }

    for (const maxSampleRate of [0, 22050.5, "22050"]) {
        await assert.rejects(processor._instrumentOptions({name: "bank", soundFont: "font.sf2", maxSampleRate: maxSampleRate}), /maxSampleRate must be a positive integer/);
    }

    await assert.rejects(processor._instrumentOptions({name: "bank", soundFont: "missing.sf2"}), /does not exist/);
});

test("SoundFont options without a SoundFont are ignored with a warning", async () => {
    const processor = new MusicBankProcessor({assetDirectory: tempDirectory(), cacheDirectory: tempDirectory()});
    const {result, warnings} = await captureConsole(() => processor._instrumentOptions({name: "bank", maxSampleRate: 22050, maxReleaseTime: 1}));

    assert.deepStrictEqual(result, {});
    assert.deepStrictEqual(warnings, [
        "Music bank bank warning: maxSampleRate only applies to SoundFont music banks and is ignored",
        "Music bank bank warning: maxReleaseTime only applies to SoundFont music banks and is ignored"
    ]);
});

test("maxReleaseTime limits the release time of the bank's sounds", async () => {
    const directory = tempDirectory();
    const midi = [writeMidi(directory, 19, 60, 36)];
    const releaseTimes = async maxReleaseTime => {
        const soundFont = {path: writeSoundFont(directory), cacheDirectory: tempDirectory(), encode: fakeEncode, maxReleaseTime: maxReleaseTime};
        const workDir = tempDirectory();
        await captureConsole(() => AudioBankBuilder.buildInstrumentBank(midi, "bank", workDir, null, {soundFont: soundFont}));
        return [...fs.readFileSync(path.join(workDir, "bank.ins"), "utf8").matchAll(/releaseTime = (\d+);/g)].map(m => Number(m[1]));
    };

    // the test SoundFont's releases are the default 1 ms, so a limit only lowers them when it is shorter
    assert.ok((await releaseTimes(null)).every(time => time <= 250000));
    assert.ok((await releaseTimes(0.0005)).every(time => time <= 500));
});
