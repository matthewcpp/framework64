// Verifies the extraction of SoundFont samples: mixing, resampling, the encoded sample cache and, in the n64_libultra
// container, VADPCM encoding with loops.

const Aifc = require("../../n64_libultra/Aifc");
const Sf2Bank = require("../../n64_libultra/Sf2Bank");
const Sf2File = require("../../n64_libultra/Sf2File");
const Sf2Samples = require("../../n64_libultra/Sf2Samples");
const Sf2Writer = require("./Sf2Writer");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { Generator, SampleType } = Sf2File;

const containerSkipReason = process.env.FW64_DOCKER_CONTAINER === "n64_libultra" ? false : "requires the n64_libultra container";

function tempDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "fw64_sf2samples_test_"));
}

function sine(length, period, amplitude) {
    // | 0 turns -0 into 0, as stored by an Int16Array
    return Array.from({length: length}, (_, i) => Math.round(amplitude * Math.sin(2 * Math.PI * i / period)) | 0);
}

/**
 * A SoundFont with a looped stereo piano (programs 0) at 44100 Hz, a one-shot mono drum (the drum kit) at 22050 Hz and
 * a looped mono organ (program 1) at 32000 Hz.  Returns {sf2, result, filePath} with result from Sf2Bank.convert.
 */
function testSoundFont() {
    const filePath = path.join(tempDirectory(), "test.sf2");
    fs.writeFileSync(filePath, Sf2Writer.build({
        samples: [
            {name: "piano L", data: sine(3000, 50, 8000), sampleRate: 44100, loopStart: 1000, loopEnd: 2000, sampleLink: 1, sampleType: SampleType.left},
            {name: "piano R", data: sine(3000, 50, 4000), sampleRate: 44100, loopStart: 1000, loopEnd: 2000, sampleLink: 0, sampleType: SampleType.right},
            {name: "drum", data: sine(1000, 20, 10000), sampleRate: 22050, originalPitch: 36},
            {name: "organ", data: sine(2000, 64, 6000), sampleRate: 32000, loopStart: 512, loopEnd: 1536}
        ],
        instruments: [
            {name: "piano", zones: [
                [[Generator.pan, -500], [Generator.sampleModes, 1], [Generator.sampleID, 0]],
                [[Generator.pan, 500], [Generator.sampleModes, 1], [Generator.sampleID, 1]]
            ]},
            {name: "drum", zones: [[[Generator.keyRange, {lo: 36, hi: 36}], [Generator.sampleID, 2]]]},
            {name: "organ", zones: [[[Generator.sampleModes, 1], [Generator.sampleID, 3]]]}
        ],
        presets: [
            {name: "Piano", bank: 0, program: 0, zones: [[[Generator.instrument, 0]]]},
            {name: "Organ", bank: 0, program: 1, zones: [[[Generator.instrument, 2]]]},
            {name: "Standard", bank: 128, program: 0, zones: [[[Generator.instrument, 1]]]}
        ]
    }));

    const sf2 = Sf2File.load(filePath);
    return {sf2: sf2, result: Sf2Bank.convert(sf2), filePath: filePath};
}

test("stereo samples are mixed, and looped samples are resampled to a whole number of loop points", () => {
    const {sf2, result} = testSoundFont();
    const entry = result.samples.get("sf0_1_r32000_loop.aifc");
    const {points, loop} = Sf2Samples.preparePoints(sf2, entry);

    // 1000 loop points at 32000 / 44100 is 725.6, rounded to 726
    assert.strictEqual(entry.encodeRate, 44100 * 726 / 1000);
    assert.strictEqual(loop.end - loop.start, 726);
    assert.strictEqual(points.length, Math.ceil(loop.end / 16) * 16 + 16);

    // the mix of 8000 and 4000 amplitude sines in phase has an amplitude of 6000, at the resampled period
    const period = 50 * entry.encodeRate / 44100;
    for (let i = 100; i < loop.end; i++) {
        assert.ok(Math.abs(points[i] - 6000 * Math.sin(2 * Math.PI * i / period)) <= 3, `point ${i}`);
    }
});

test("one-shot samples are resampled to the capped rate, and samples at that rate are only truncated", () => {
    const {sf2, result} = testSoundFont();

    // the drum is below the cap and is not resampled
    let prepared = Sf2Samples.preparePoints(sf2, result.samples.get("sf2_r22050.aifc"));
    assert.deepStrictEqual([...prepared.points], sine(1000, 20, 10000));
    assert.strictEqual(prepared.loop, null);

    // the organ is at the cap: its loop is kept and the points stop one frame after the frame containing the loop end
    prepared = Sf2Samples.preparePoints(sf2, result.samples.get("sf3_r32000_loop.aifc"));
    assert.deepStrictEqual(prepared.loop, {start: 512, end: 1536});
    assert.deepStrictEqual([...prepared.points], sine(1552, 64, 6000));
});

test("samples are encoded once and then copied from the cache", async () => {
    const {sf2, result, filePath} = testSoundFont();
    const cacheDirectory = tempDirectory();
    const encoded = [];
    const fakeEncode = async (sf2, entry, aifcPath) => {
        encoded.push(path.basename(aifcPath));
        fs.writeFileSync(aifcPath, JSON.stringify(entry));
    };
    const names = [...result.samples.keys()];
    const options = {cacheDirectory: cacheDirectory, soundFontKey: Sf2Samples.soundFontKey(filePath), encode: fakeEncode};

    const firstDest = tempDirectory();
    assert.deepStrictEqual(await Sf2Samples.extract(sf2, result.samples, [...names, names[0]], firstDest, options), {encoded: 3, cached: 0});
    assert.deepStrictEqual(encoded.sort(), [...names].sort());

    const secondDest = tempDirectory();
    assert.deepStrictEqual(await Sf2Samples.extract(sf2, result.samples, names, secondDest, options), {encoded: 0, cached: 3});
    assert.strictEqual(encoded.length, 3);

    for (const name of names) {
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(secondDest, name), "utf8")), result.samples.get(name));
    }

    // only the cached files remain, the temporary encoding directories are removed
    const cacheDir = path.join(cacheDirectory, "soundfont_samples", options.soundFontKey, `v${Sf2Samples.CacheVersion}`);
    assert.deepStrictEqual(fs.readdirSync(cacheDir).sort(), [...names].sort());
});

test("a failed encode leaves nothing in the cache", async () => {
    const {sf2, result, filePath} = testSoundFont();
    const cacheDirectory = tempDirectory();
    const options = {cacheDirectory: cacheDirectory, soundFontKey: Sf2Samples.soundFontKey(filePath), encode: async (sf2, entry, aifcPath) => {
        fs.writeFileSync(aifcPath, "partial");
        throw new Error("encoder failed");
    }};

    await assert.rejects(Sf2Samples.extract(sf2, result.samples, ["sf2_r22050.aifc"], tempDirectory(), options), /encoder failed/);
    assert.deepStrictEqual(fs.readdirSync(path.join(cacheDirectory, "soundfont_samples", options.soundFontKey, `v${Sf2Samples.CacheVersion}`)), []);
});

test("unknown sample names fail", async () => {
    const {sf2, result, filePath} = testSoundFont();
    const options = {cacheDirectory: tempDirectory(), soundFontKey: Sf2Samples.soundFontKey(filePath), encode: async () => {}};

    await assert.rejects(Sf2Samples.extract(sf2, result.samples, ["missing.aifc"], tempDirectory(), options), /unknown SoundFont sample: missing\.aifc/);
});

test("the SoundFont key changes when the file changes", () => {
    const {filePath} = testSoundFont();
    const key = Sf2Samples.soundFontKey(filePath);

    assert.match(key, /^[0-9a-f]{16}$/);
    assert.strictEqual(Sf2Samples.soundFontKey(filePath), key);

    fs.utimesSync(filePath, new Date(2020, 0, 1), new Date(2020, 0, 1));
    assert.notStrictEqual(Sf2Samples.soundFontKey(filePath), key);
});

test("samples are VADPCM encoded with their loops", {skip: containerSkipReason}, async () => {
    const {sf2, result, filePath} = testSoundFont();
    const destDirectory = tempDirectory();
    const options = {cacheDirectory: tempDirectory(), soundFontKey: Sf2Samples.soundFontKey(filePath)};

    assert.deepStrictEqual(await Sf2Samples.extract(sf2, result.samples, [...result.samples.keys()], destDirectory, options), {encoded: 3, cached: 0});

    // the piano loop is 726 points, which vadpcm_enc repeats to reach its minimum loop length of 800 points
    const pianoLoop = Sf2Samples.preparePoints(sf2, result.samples.get("sf0_1_r32000_loop.aifc")).loop;
    const piano = Aifc.load(path.join(destDirectory, "sf0_1_r32000_loop.aifc"));
    assert.deepStrictEqual([piano.loops.length, piano.loops[0].start, piano.loops[0].end], [1, pianoLoop.start, pianoLoop.start + 2 * 726]);

    const organ = Aifc.load(path.join(destDirectory, "sf3_r32000_loop.aifc"));
    assert.deepStrictEqual(organ.loops.map(loop => [loop.start, loop.end, loop.count >>> 0]), [[512, 1536, 0xffffffff]]);

    const drum = Aifc.load(path.join(destDirectory, "sf2_r22050.aifc"));
    assert.deepStrictEqual(drum.loops, []);
    // VADPCM frames are 9 bytes for 16 points.  vadpcm_enc includes the pad byte of an odd sized SSND chunk in its size
    const frameBytes = Math.ceil(1000 / 16) * 9;
    assert.strictEqual(drum.soundData.length, frameBytes + (frameBytes & 1));
});
