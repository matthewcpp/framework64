// Verifies the SoundFont 2 reader using small SoundFonts built by Sf2Writer.
// Set FW64_TEST_SOUNDFONT to the path of a General MIDI SoundFont to also read a real file, these tests are skipped
// otherwise.

const Sf2File = require("../../n64_libultra/Sf2File");
const Sf2Writer = require("./Sf2Writer");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { Generator, SampleType } = Sf2File;

function writeSoundFont(description) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fw64_sf2_test_"));
    const filePath = path.join(directory, "test.sf2");
    fs.writeFileSync(filePath, Sf2Writer.build(description));
    return filePath;
}

/** A SoundFont with a stereo piano made of two instrument zones per side, and a drum kit with a global zone */
const testSoundFont = {
    info: {INAM: "Test Font", ICOP: "Nobody"},
    samples: [
        {name: "Piano L", data: [0, 100, -100, 32767, -32768], sampleRate: 44100, originalPitch: 60, pitchCorrection: -5, loopStart: 1, loopEnd: 4, sampleLink: 1, sampleType: SampleType.left},
        {name: "Piano R", data: [1, 2, 3, 4, 5], sampleRate: 44100, originalPitch: 60, pitchCorrection: -5, loopStart: 1, loopEnd: 4, sampleLink: 0, sampleType: SampleType.right},
        {name: "Kick", data: [7, 8, 9], sampleRate: 22050, originalPitch: 36}
    ],
    instruments: [
        {name: "Piano", zones: [
            [[Generator.keyRange, {lo: 0, hi: 127}], [Generator.pan, -500], [Generator.sampleID, 0]],
            [[Generator.keyRange, {lo: 0, hi: 127}], [Generator.pan, 500], [Generator.sampleID, 1]]
        ]},
        {name: "Drums", zones: [
            [[Generator.releaseVolEnv, -1200], [Generator.exclusiveClass, 1]],
            [[Generator.keyRange, {lo: 35, hi: 36}], [Generator.velRange, {lo: 1, hi: 100}], [Generator.scaleTuning, 0], [Generator.sampleID, 2]]
        ]}
    ],
    presets: [
        {name: "Grand Piano", bank: 0, program: 0, zones: [
            [[Generator.initialAttenuation, 10]],
            [[Generator.keyRange, {lo: 21, hi: 108}], [Generator.fineTune, -10], [Generator.instrument, 0]]
        ]},
        {name: "Standard", bank: 128, program: 0, zones: [
            [[Generator.instrument, 1]]
        ]}
    ]
};

test("reads the SoundFont information", () => {
    const sf2 = Sf2File.load(writeSoundFont(testSoundFont));

    assert.deepStrictEqual(sf2.info, {version: {major: 2, minor: 1}, name: "Test Font", copyright: "Nobody", comment: "", engineer: ""});
});

test("reads presets with their global zone and zones", () => {
    const sf2 = Sf2File.load(writeSoundFont(testSoundFont));

    assert.deepStrictEqual(sf2.presets.map(p => [p.name, p.bank, p.program, p.zones.length]), [["Grand Piano", 0, 0, 1], ["Standard", 128, 0, 1]]);

    const piano = sf2.presets[0];
    assert.deepStrictEqual(piano.globalZone.generators, new Map([[Generator.initialAttenuation, 10]]));
    assert.strictEqual(piano.globalZone.keyRange, null);
    assert.deepStrictEqual(piano.zones[0].generators, new Map([[Generator.keyRange, {lo: 21, hi: 108}], [Generator.fineTune, -10], [Generator.instrument, 0]]));
    assert.deepStrictEqual(piano.zones[0].keyRange, {lo: 21, hi: 108});
    assert.strictEqual(piano.zones[0].velRange, null);

    assert.strictEqual(sf2.presets[1].globalZone, null);
});

test("reads instruments with their global zone and zones", () => {
    const sf2 = Sf2File.load(writeSoundFont(testSoundFont));

    assert.deepStrictEqual(sf2.instruments.map(i => [i.name, i.zones.length]), [["Piano", 2], ["Drums", 1]]);
    assert.strictEqual(sf2.instruments[0].globalZone, null);
    assert.deepStrictEqual(sf2.instruments[0].zones.map(z => z.generators.get(Generator.pan)), [-500, 500]);

    const drums = sf2.instruments[1];
    assert.deepStrictEqual(drums.globalZone.generators, new Map([[Generator.releaseVolEnv, -1200], [Generator.exclusiveClass, 1]]));
    assert.deepStrictEqual(drums.zones[0].keyRange, {lo: 35, hi: 36});
    assert.deepStrictEqual(drums.zones[0].velRange, {lo: 1, hi: 100});
    assert.strictEqual(drums.zones[0].generators.get(Generator.scaleTuning), 0);
    assert.strictEqual(drums.zones[0].generators.get(Generator.sampleID), 2);
});

test("reads sample headers", () => {
    const sf2 = Sf2File.load(writeSoundFont(testSoundFont));

    // each sample is followed by 46 zero points
    assert.deepStrictEqual(sf2.samples[0], {name: "Piano L", start: 0, end: 5, loopStart: 1, loopEnd: 4, sampleRate: 44100, originalPitch: 60, pitchCorrection: -5, sampleLink: 1, sampleType: SampleType.left});
    assert.deepStrictEqual([sf2.samples[1].start, sf2.samples[1].end, sf2.samples[1].sampleLink, sf2.samples[1].sampleType], [51, 56, 0, SampleType.right]);
    assert.deepStrictEqual([sf2.samples[2].start, sf2.samples[2].sampleRate, sf2.samples[2].originalPitch], [102, 22050, 36]);
});

test("reads sample points from the file", () => {
    const sf2 = Sf2File.load(writeSoundFont(testSoundFont));

    assert.deepStrictEqual(sf2.readSamples(sf2.samples[0]), new Int16Array([0, 100, -100, 32767, -32768]));
    assert.deepStrictEqual(sf2.readSamples(sf2.samples[1]), new Int16Array([1, 2, 3, 4, 5]));
    assert.deepStrictEqual(sf2.readSamples(sf2.samples[2]), new Int16Array([7, 8, 9]));
});

test("generators after the terminal generator, and later zones without one, are ignored", () => {
    const sf2 = Sf2File.load(writeSoundFont({
        samples: [{name: "s", data: [1]}],
        instruments: [{name: "i", zones: [
            [[Generator.sampleID, 0], [Generator.pan, 100]],
            [[Generator.pan, 200]]
        ]}],
        presets: [{name: "p", zones: [[[Generator.instrument, 0]]]}]
    }));

    assert.strictEqual(sf2.instruments[0].globalZone, null);
    assert.deepStrictEqual(sf2.instruments[0].zones.map(z => z.generators), [new Map([[Generator.sampleID, 0]])]);
});

test("a file that is not a SoundFont fails", () => {
    const filePath = writeSoundFont(testSoundFont);
    fs.writeFileSync(filePath, Buffer.from("RIFF\x04\0\0\0WAVE"));

    assert.throws(() => Sf2File.load(filePath), /not an SF2 file/);
});

test("SF3 files fail with a clear message", () => {
    assert.throws(() => Sf2File.load(writeSoundFont({...testSoundFont, version: [3, 1]})), /SF3, compressed samples\) is not supported/);
});

test("a missing pdta chunk fails", () => {
    assert.throws(() => Sf2File.load(writeSoundFont({...testSoundFont, chunks: {imod: null}})), /missing the imod chunk/);
});

test("a chunk whose size is not a multiple of its record size fails", () => {
    assert.throws(() => Sf2File.load(writeSoundFont({...testSoundFont, chunks: {pgen: Buffer.alloc(6)}})), /pgen chunk size 6/);
});

test("zone and generator counts must match the file", () => {
    assert.throws(() => Sf2File.load(writeSoundFont({...testSoundFont, chunks: {pgen: Buffer.alloc(4)}})), /preset generator count/);
    assert.throws(() => Sf2File.load(writeSoundFont({...testSoundFont, chunks: {ibag: Buffer.alloc(4)}})), /instrument zone count/);
});

test("a zone that refers to a missing instrument or sample fails", () => {
    const missingInstrument = structuredClone(testSoundFont);
    missingInstrument.presets[1].zones[0] = [[Generator.instrument, 2]];
    assert.throws(() => Sf2File.load(writeSoundFont(missingInstrument)), /preset Standard refers to instrument 2, which does not exist/);

    const missingSample = structuredClone(testSoundFont);
    missingSample.instruments[1].zones[1] = [[Generator.sampleID, 3]];
    assert.throws(() => Sf2File.load(writeSoundFont(missingSample)), /instrument Drums refers to sample 3, which does not exist/);
});

test("a sample outside the sample data fails", () => {
    const description = structuredClone(testSoundFont);
    description.samples[2].header = {end: 1000};

    assert.throws(() => Sf2File.load(writeSoundFont(description)), /sample Kick range 102-1000 is outside the sample data/);
});

test("ROM samples can be read as headers but not as sample points", () => {
    const description = structuredClone(testSoundFont);
    description.samples[2].header = {start: 5000, end: 6000, sampleType: SampleType.rom | SampleType.mono};
    const sf2 = Sf2File.load(writeSoundFont(description));

    assert.throws(() => sf2.readSamples(sf2.samples[2]), /stored in ROM/);
});

const realSoundFont = process.env.FW64_TEST_SOUNDFONT;
const realSkipReason = realSoundFont ? false : "FW64_TEST_SOUNDFONT is not set";

test("reads a General MIDI SoundFont", {skip: realSkipReason}, () => {
    const sf2 = Sf2File.load(realSoundFont);
    const presets = new Map(sf2.presets.map(preset => [`${preset.bank}:${preset.program}`, preset]));

    for (let program = 0; program < 128; program++) {
        assert.ok(presets.has(`0:${program}`), `program ${program}`);
    }
    assert.ok(presets.has("128:0"), "drum kit");

    // every zone of the General MIDI presets leads to samples that can be read
    for (const preset of [...Array(128).keys()].map(program => presets.get(`0:${program}`)).concat(presets.get("128:0"))) {
        for (const zone of preset.zones) {
            const instrument = sf2.instruments[zone.generators.get(Generator.instrument)];
            assert.ok(instrument.zones.length > 0, `${preset.name}: instrument ${instrument.name} has zones`);

            for (const instrumentZone of instrument.zones) {
                const sample = sf2.samples[instrumentZone.generators.get(Generator.sampleID)];
                assert.ok(sample.end > sample.start, `${instrument.name}: sample ${sample.name} is not empty`);
                assert.ok(sample.sampleRate > 0, `${instrument.name}: sample ${sample.name} rate`);
            }
        }
    }

    const sample = sf2.samples[0];
    assert.strictEqual(sf2.readSamples(sample).length, sample.end - sample.start);

    // known contents of GeneralUser GS 1.471 (see docs/n64_libultra_audio.md, Phase 4)
    if (sf2.info.name === "GeneralUser GS 1.471") {
        assert.strictEqual(sf2.presets.length, 269);
        assert.strictEqual(sf2.samples.length, 864);
        assert.strictEqual(presets.get("0:101").name, "Goblin");
        assert.strictEqual(presets.get("0:46").name, "Orchestral Harp");
        assert.ok(sf2.samples.every(s => s.sampleType === SampleType.mono));
    }
});
