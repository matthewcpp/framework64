// Verifies the conversion of SoundFonts to JSON instrument banks using small SoundFonts built by Sf2Writer.
// Set FW64_TEST_SOUNDFONT to the path of a General MIDI SoundFont to also convert a real file and filter the example
// songs with it, these tests are skipped otherwise.

const InsFile = require("../../n64_libultra/InsFile");
const Json2Ins = require("../../n64_libultra/Json2Ins");
const MidiType0 = require("../../n64_libultra/MidiType0");
const Sf2Bank = require("../../n64_libultra/Sf2Bank");
const Sf2File = require("../../n64_libultra/Sf2File");
const Sf2Writer = require("./Sf2Writer");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { Generator, SampleType } = Sf2File;

function tempDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "fw64_sf2bank_test_"));
}

function loadSoundFont(description) {
    const filePath = path.join(tempDirectory(), "test.sf2");
    fs.writeFileSync(filePath, Sf2Writer.build(description));
    return Sf2File.load(filePath);
}

/** A sample with enough points for any loop used in these tests */
function sample(name, options = {}) {
    return {name: name, data: new Array(100).fill(0), sampleRate: 32000, originalPitch: 60, loopStart: 10, loopEnd: 90, ...options};
}

function zone(sampleIndex, generators = []) {
    return [...generators, [Generator.sampleID, sampleIndex]];
}

/** Converts a SoundFont with a single preset (bank 0, program 0) playing an instrument with the supplied zones */
function convertInstrument(samples, zones, options = {}) {
    const sf2 = loadSoundFont({
        samples: samples,
        instruments: [{name: "Instrument", zones: zones}],
        presets: [{name: options.presetName ?? "Test Preset", bank: 0, program: 0, zones: options.presetZones ?? [[[Generator.instrument, 0]]]}]
    });

    return Sf2Bank.convert(sf2, options.convert);
}

/** Returns the sounds of an instrument with their keymap, envelope and sample entry */
function soundsOf(result, instrumentIndex = 0) {
    const bank = result.bank;
    return bank.instruments[instrumentIndex].sounds.map(index => ({
        ...bank.sounds[index],
        keymap: bank.keymaps[bank.sounds[index].keymap],
        envelope: bank.envelopes[bank.sounds[index].envelope],
        sample: result.samples.get(bank.sounds[index].use)
    }));
}

/** Pitch of a key in cents relative to playing the sample at the output rate, as computed by the sequence players */
function keyCents(keymap, key) {
    return (key - keymap.keyBase) * 100 + keymap.detune;
}

/**
 * Checks every key and velocity: the binary search finds the sound that a linear scan finds, keymaps don't overlap,
 * and expected(key, velocity) returns the sample index (or null) that should play.
 */
function assertLookup(result, instrumentIndex, expected) {
    const bank = result.bank;
    const sounds = bank.instruments[instrumentIndex].sounds;

    for (let key = 0; key < 128; key++) {
        for (let velocity = 1; velocity < 128; velocity++) {
            const matches = sounds.filter(index => {
                const keymap = bank.keymaps[bank.sounds[index].keymap];
                return key >= keymap.keyMin && key <= keymap.keyMax && velocity >= keymap.velocityMin && velocity <= keymap.velocityMax;
            });

            assert.ok(matches.length <= 1, `key ${key} velocity ${velocity} matches ${matches.length} sounds`);
            const found = Sf2Bank.lookupSound(bank, instrumentIndex, key, velocity);
            assert.strictEqual(found, matches[0] ?? null, `key ${key} velocity ${velocity} binary search`);

            if (expected) {
                const sampleIndex = found === null ? null : result.samples.get(bank.sounds[found].use).sample;
                assert.strictEqual(sampleIndex, expected(key, velocity), `key ${key} velocity ${velocity} sample`);
            }
        }
    }
}

test("instrument generators are overridden by local zones and preset generators are added", () => {
    const result = convertInstrument([sample("s")], [
        [[Generator.pan, 100], [Generator.initialAttenuation, 30]],
        zone(0, [[Generator.keyRange, {lo: 0, hi: 60}], [Generator.pan, -200]])
    ], {presetZones: [
        [[Generator.pan, 1000], [Generator.initialAttenuation, 30]],
        [[Generator.keyRange, {lo: 40, hi: 127}], [Generator.pan, 50], [Generator.overridingRootKey, 30], [Generator.instrument, 0]]
    ]});
    const [sound] = soundsOf(result);

    // keys intersect, pan -200 + 50, attenuation 30 + 30 (the preset global zone), the preset root key override is not allowed
    assert.deepStrictEqual([sound.keymap.keyMin, sound.keymap.keyMax, sound.keymap.keyBase], [40, 60, 60]);
    assert.strictEqual(sound.pan, Math.round(64 - 150 * 64 / 500));
    // attenuation is scaled by 0.4 like EMU sound cards and FluidSynth, see Sf2Bank.AttenuationScale
    assert.strictEqual(sound.volume, Math.round(127 * Math.pow(10, -60 * 0.4 / 200)));
});

test("initial attenuation is scaled by 0.4, as by EMU sound cards and FluidSynth", () => {
    assert.strictEqual(Sf2Bank.AttenuationScale, 0.4);

    // 150 cB, about GeneralUser's strings: 15 dB as specified, 6 dB as played by FluidSynth
    const [sound] = soundsOf(convertInstrument([sample("s")], [zone(0, [[Generator.initialAttenuation, 150]])]));
    assert.strictEqual(sound.volume, Math.round(127 * Math.pow(10, -60 / 200)));

    // the sustain level of the volume envelope is not scaled
    const [sustained] = soundsOf(convertInstrument([sample("s")], [zone(0, [[Generator.sustainVolEnv, 150]])]));
    assert.strictEqual(sustained.envelope.decayVolume, Math.round(127 * Math.pow(10, -150 / 200)));
});

test("combined values are clamped to the specification ranges", () => {
    const result = convertInstrument([sample("s")], [zone(0, [[Generator.pan, 400]])], {
        presetZones: [[[Generator.pan, 400], [Generator.instrument, 0]]]
    });

    assert.strictEqual(soundsOf(result)[0].pan, 127);
});

test("zones are arranged in key columns with velocity layers that the binary search can find", () => {
    // velocity splits differ between key ranges, and keys 61-69 play nothing
    const result = convertInstrument([sample("a"), sample("b"), sample("c"), sample("d")], [
        zone(0, [[Generator.keyRange, {lo: 0, hi: 60}], [Generator.velRange, {lo: 0, hi: 64}]]),
        zone(1, [[Generator.keyRange, {lo: 0, hi: 40}], [Generator.velRange, {lo: 65, hi: 127}]]),
        zone(2, [[Generator.keyRange, {lo: 41, hi: 60}], [Generator.velRange, {lo: 65, hi: 127}]]),
        zone(3, [[Generator.keyRange, {lo: 70, hi: 127}]])
    ]);

    assertLookup(result, 0, (key, velocity) => {
        if (key <= 60) {
            return velocity <= 64 ? 0 : (key <= 40 ? 1 : 2);
        }
        return key >= 70 ? 3 : null;
    });

    // zone a is split by the column boundary at key 41, adjacent columns with different layers are not merged
    assert.deepStrictEqual(soundsOf(result).map(s => [s.keymap.keyMin, s.keymap.keyMax, s.keymap.velocityMin, s.keymap.velocityMax]),
        [[0, 40, 0, 64], [0, 40, 65, 127], [41, 60, 0, 64], [41, 60, 65, 127], [70, 127, 0, 127]]);
});

test("overlapping layers are reduced to the most prominent one with the average pan", () => {
    const result = convertInstrument([sample("quiet"), sample("loud")], [
        zone(0, [[Generator.initialAttenuation, 100], [Generator.pan, -500]]),
        zone(1, [[Generator.keyRange, {lo: 50, hi: 70}], [Generator.pan, 200]])
    ]);

    assertLookup(result, 0, key => key >= 50 && key <= 70 ? 1 : 0);

    const sounds = soundsOf(result);
    assert.deepStrictEqual(sounds.map(s => [s.keymap.keyMin, s.keymap.keyMax, s.sample.sample, s.pan]),
        [[0, 49, 0, 0], [50, 70, 1, Math.round(64 - 150 * 64 / 500)], [71, 127, 0, 0]]);
    assert.deepStrictEqual(result.warnings, ["Test Preset: up to 2 overlapping layers reduced to 1"]);
});

test("adjacent columns and layers with the same result are merged", () => {
    const result = convertInstrument([sample("a")], [
        zone(0, [[Generator.keyRange, {lo: 0, hi: 63}]]),
        zone(0, [[Generator.keyRange, {lo: 64, hi: 127}]])
    ]);

    assert.deepStrictEqual(soundsOf(result).map(s => [s.keymap.keyMin, s.keymap.keyMax]), [[0, 127]]);
});

test("linked stereo samples are mixed to a single centred sound", () => {
    const result = convertInstrument([
        sample("left", {sampleLink: 1, sampleType: SampleType.left}),
        sample("right", {sampleLink: 0, sampleType: SampleType.right})
    ], [
        zone(0, [[Generator.pan, -500], [Generator.initialAttenuation, 20]]),
        zone(1, [[Generator.pan, 500], [Generator.initialAttenuation, 10]])
    ]);

    const sounds = soundsOf(result);
    assert.strictEqual(sounds.length, 1);
    assert.strictEqual(sounds[0].use, "sf0_1_r32000.aifc");
    assert.strictEqual(sounds[0].pan, 64);
    assert.strictEqual(sounds[0].volume, Math.round(127 * Math.pow(10, -10 * 0.4 / 200)));
    assert.deepStrictEqual(sounds[0].sample, {sample: 0, linkedSample: 1, linkedStart: 146, start: 0, end: 100, loop: null, sourceRate: 32000, encodeRate: 32000});
    assert.deepStrictEqual(result.warnings, []);
});

test("stereo samples with different loops are played as separate layers", () => {
    const result = convertInstrument([
        sample("left", {sampleLink: 1, sampleType: SampleType.left}),
        sample("right", {sampleLink: 0, sampleType: SampleType.right, loopStart: 12})
    ], [
        zone(0, [[Generator.pan, -500], [Generator.sampleModes, 1]]),
        zone(1, [[Generator.pan, 500], [Generator.sampleModes, 1]])
    ]);

    const sounds = soundsOf(result);
    assert.deepStrictEqual(sounds.map(s => [s.use, s.pan]), [["sf0_r32000_loop.aifc", 64]]);
    assert.deepStrictEqual(result.warnings, [
        "Test Preset: 2 stereo sample(s) have no linked sample with the same rate, length and loop, and are played as separate layers",
        "Test Preset: up to 2 overlapping layers reduced to 1"
    ]);
});

test("keymaps are tuned for the output rate from the sample's encode rate, root key and tuning", () => {
    // encoded at the output rate: only the tuning (pitch correction -5 and fine tune -10) remains
    let [sound] = soundsOf(convertInstrument([sample("s", {sampleRate: 44100, pitchCorrection: -5})], [zone(0, [[Generator.fineTune, -10]])]));
    assert.deepStrictEqual([sound.keymap.keyBase, sound.keymap.detune, sound.sample.encodeRate, sound.use], [60, -15, 32000, "sf0_r32000.aifc"]);

    // 1200 * log2(22050 / 32000) = -644.9 cents
    [sound] = soundsOf(convertInstrument([sample("s", {sampleRate: 22050})], [zone(0)]));
    assert.deepStrictEqual([sound.keymap.keyBase, sound.keymap.detune, sound.sample.encodeRate], [66, -45, 22050]);

    // overridingRootKey and coarseTune
    [sound] = soundsOf(convertInstrument([sample("s")], [zone(0, [[Generator.overridingRootKey, 48], [Generator.coarseTune, 2]])]));
    assert.deepStrictEqual([sound.keymap.keyBase, sound.keymap.detune], [46, 0]);

    // a lower maxSampleRate: one octave down
    [sound] = soundsOf(convertInstrument([sample("s", {sampleRate: 44100})], [zone(0)], {convert: {maxSampleRate: 16000}}));
    assert.deepStrictEqual([sound.keymap.keyBase, sound.keymap.detune, sound.sample.encodeRate, sound.use], [72, 0, 16000, "sf0_r16000.aifc"]);
});

test("resampled loops are encoded at the rate giving a whole number of loop points, and tuned for it", () => {
    const looped = sample("s", {data: new Array(1200).fill(0), sampleRate: 44100, loopStart: 100, loopEnd: 1100});

    // 1000 loop points at 32000 / 44100 is 725.6 points, rounded to 726: 44100 * 726 / 1000 = 32016.6 Hz
    let [sound] = soundsOf(convertInstrument([looped], [zone(0, [[Generator.sampleModes, 1]])]));
    const exactRate = 44100 * 726 / 1000;
    const cents = 1200 * Math.log2(exactRate / 32000);
    assert.strictEqual(sound.sample.encodeRate, exactRate);
    assert.strictEqual(sound.use, "sf0_r32000_loop.aifc");
    assert.deepStrictEqual([sound.keymap.keyBase, sound.keymap.detune], [60 - Math.round(cents / 100), Math.round(cents)]);

    // one-shot sounds, and loops which are not resampled, use the capped rate
    [sound] = soundsOf(convertInstrument([looped], [zone(0)]));
    assert.strictEqual(sound.sample.encodeRate, 32000);
    [sound] = soundsOf(convertInstrument([looped], [zone(0, [[Generator.sampleModes, 1]])], {convert: {maxSampleRate: 48000}}));
    assert.strictEqual(sound.sample.encodeRate, 44100);
});

test("zones with a scale tuning other than 100 get a keymap per key, splitting their whole column", () => {
    const result = convertInstrument([sample("drum", {originalPitch: 36}), sample("other")], [
        zone(0, [[Generator.keyRange, {lo: 35, hi: 37}], [Generator.velRange, {lo: 0, hi: 63}], [Generator.scaleTuning, 0], [Generator.fineTune, 30]]),
        zone(1, [[Generator.keyRange, {lo: 35, hi: 37}], [Generator.velRange, {lo: 64, hi: 127}]])
    ]);
    const sounds = soundsOf(result);

    assertLookup(result, 0, (key, velocity) => key >= 35 && key <= 37 ? (velocity <= 63 ? 0 : 1) : null);
    assert.deepStrictEqual(sounds.map(s => [s.keymap.keyMin, s.keymap.keyMax, s.keymap.velocityMin]), [[35, 35, 0], [35, 35, 64], [36, 36, 0], [36, 36, 64], [37, 37, 0], [37, 37, 64]]);

    // with a scale tuning of 0 every key plays the sample at its root key pitch plus the tuning
    for (const sound of sounds.filter(s => s.sample.sample === 0)) {
        assert.strictEqual(keyCents(sound.keymap, sound.keymap.keyMin), 30);
    }
    // the other zone plays each key at its normal pitch
    for (const sound of sounds.filter(s => s.sample.sample === 1)) {
        assert.strictEqual(keyCents(sound.keymap, sound.keymap.keyMin), (sound.keymap.keyMin - 60) * 100);
    }
});

test("a keyBase that cannot be represented is clamped with a warning", () => {
    const result = convertInstrument([sample("s", {originalPitch: 0})], [zone(0, [[Generator.coarseTune, 120]])]);

    assert.strictEqual(soundsOf(result)[0].keymap.keyBase, 0);
    assert.deepStrictEqual(result.warnings, ["Test Preset: keys 0-127 need a keyBase of -120, which is clamped to 0 and plays out of tune"]);
});

test("volume envelopes are converted to microseconds and libultra volumes", () => {
    // a looped sample and a long release limit, so that the release is not limited, see the release tests below
    const result = convertInstrument([sample("s")], [zone(0, [
        [Generator.sampleModes, 1],
        [Generator.delayVolEnv, -12000],
        [Generator.attackVolEnv, 0],
        [Generator.holdVolEnv, -12000],
        [Generator.decayVolEnv, 1200],
        [Generator.sustainVolEnv, 60],
        [Generator.releaseVolEnv, 0]
    ])], {convert: {maxReleaseTime: 10}});

    // decay is the time for 100 dB, reaching a sustain level of 6 dB takes 6% of it.  -12000 timecents is 2^-10 s
    assert.deepStrictEqual(soundsOf(result)[0].envelope, {
        name: "env0",
        attackTime: 977 + 1000000,
        attackVolume: 127,
        decayTime: 977 + Math.round(2000000 * 60 / 1000),
        decayVolume: Math.round(127 * Math.pow(10, -60 / 200)),
        releaseTime: 1000000
    });
});

test("default envelopes have short times and full sustain, silent sustain levels have a decay volume of 0", () => {
    let envelope = soundsOf(convertInstrument([sample("s")], [zone(0)]))[0].envelope;
    assert.deepStrictEqual(envelope, {name: "env0", attackTime: 2 * 977, attackVolume: 127, decayTime: 977, decayVolume: 127, releaseTime: 977});

    envelope = soundsOf(convertInstrument([sample("s")], [zone(0, [[Generator.sustainVolEnv, 1440], [Generator.decayVolEnv, 0]])]))[0].envelope;
    assert.deepStrictEqual([envelope.decayTime, envelope.decayVolume], [977 + 1000000, 0]);
});

test("release times are limited to maxReleaseTime, 0.25 s by default", () => {
    assert.strictEqual(Sf2Bank.DefaultMaxReleaseTime, 0.25);
    const looped = [zone(0, [[Generator.sampleModes, 1], [Generator.releaseVolEnv, 1200]])];

    // a release of 1200 timecents is 2 s
    assert.strictEqual(soundsOf(convertInstrument([sample("s")], looped))[0].envelope.releaseTime, 250000);
    assert.strictEqual(soundsOf(convertInstrument([sample("s")], looped, {convert: {maxReleaseTime: 0.5}}))[0].envelope.releaseTime, 500000);
    assert.strictEqual(soundsOf(convertInstrument([sample("s")], looped, {convert: {maxReleaseTime: 5}}))[0].envelope.releaseTime, 2000000);

    for (const maxReleaseTime of [0, -1, "1"]) {
        assert.throws(() => convertInstrument([sample("s")], looped, {convert: {maxReleaseTime: maxReleaseTime}}), /maxReleaseTime must be a positive number/);
    }
});

test("one-shot releases are limited to the time the sample plays at the lowest key", () => {
    // 32000 points at 32000 Hz play for 1 s at the root key 60, and for 2 s at key 48, one octave lower
    const long = sample("s", {data: new Array(32000).fill(0)});
    const release = zones => soundsOf(convertInstrument([long], zones, {convert: {maxReleaseTime: 10}}))[0].envelope.releaseTime;

    assert.strictEqual(release([zone(0, [[Generator.keyRange, {lo: 60, hi: 72}], [Generator.releaseVolEnv, 2400]])]), 1000000);
    assert.strictEqual(release([zone(0, [[Generator.keyRange, {lo: 48, hi: 72}], [Generator.releaseVolEnv, 2400]])]), 2000000);
    // above the root key the sample plays faster, up to the synthesizer's maximum pitch ratio of 2
    assert.strictEqual(release([zone(0, [[Generator.keyRange, {lo: 84, hi: 96}], [Generator.releaseVolEnv, 2400]])]), 500000);
    // a shorter release is kept, and looped sounds are not limited by their sample's length
    assert.strictEqual(release([zone(0, [[Generator.keyRange, {lo: 60, hi: 72}], [Generator.releaseVolEnv, 0]])]), 1000000);
    assert.strictEqual(release([zone(0, [[Generator.keyRange, {lo: 60, hi: 72}], [Generator.releaseVolEnv, -1200]])]), 500000);
    assert.strictEqual(release([zone(0, [[Generator.keyRange, {lo: 60, hi: 72}], [Generator.releaseVolEnv, 2400], [Generator.sampleModes, 1]])]), 4000000);
});

test("key scaled hold and decay are evaluated at the middle key of each key range", () => {
    const result = convertInstrument([sample("s"), sample("t")], [
        zone(0, [[Generator.keyRange, {lo: 70, hi: 74}], [Generator.decayVolEnv, 1200], [Generator.keynumToVolEnvDecay, 100], [Generator.sustainVolEnv, 1000]]),
        zone(1, [[Generator.keyRange, {lo: 48, hi: 48}], [Generator.holdVolEnv, 0], [Generator.keynumToVolEnvHold, 100]])
    ]);
    const [low, high] = soundsOf(result);

    // key 72: 1200 + 100 * (60 - 72) = 0 timecents, 1 second to reach silence
    assert.strictEqual(high.envelope.decayTime, 977 + 1000000);
    // key 48: 0 + 100 * (60 - 48) = 1200 timecents of hold, the default decay takes no time with a sustain of 0 dB
    assert.strictEqual(low.envelope.decayTime, 2000000);
});

test("identical envelopes are shared", () => {
    // looped, so that the release is not limited by the playing time of the samples at their different keys
    const result = convertInstrument([sample("a"), sample("b")], [
        zone(0, [[Generator.keyRange, {lo: 0, hi: 59}], [Generator.releaseVolEnv, 0], [Generator.sampleModes, 1]]),
        zone(1, [[Generator.keyRange, {lo: 60, hi: 127}], [Generator.releaseVolEnv, 0], [Generator.sampleModes, 1]])
    ]);

    assert.strictEqual(result.bank.envelopes.length, 1);
    assert.deepStrictEqual(soundsOf(result).map(s => s.envelope.name), ["env0", "env0"]);
});

test("looped and one-shot zones use separate sample entries", () => {
    const result = convertInstrument([sample("s")], [
        zone(0, [[Generator.keyRange, {lo: 0, hi: 59}], [Generator.sampleModes, 1]]),
        zone(0, [[Generator.keyRange, {lo: 60, hi: 127}]])
    ]);

    assert.deepStrictEqual(soundsOf(result).map(s => [s.use, s.sample.loop]), [["sf0_r32000_loop.aifc", {start: 10, end: 90}], ["sf0_r32000.aifc", null]]);
});

test("loop mode 3 loops, and an invalid loop plays the sample without looping", () => {
    let result = convertInstrument([sample("s")], [zone(0, [[Generator.sampleModes, 3]])]);
    assert.deepStrictEqual(soundsOf(result)[0].sample.loop, {start: 10, end: 90});

    result = convertInstrument([sample("s", {loopStart: 50, loopEnd: 50})], [zone(0, [[Generator.sampleModes, 1]])]);
    assert.strictEqual(soundsOf(result)[0].sample.loop, null);
    assert.deepStrictEqual(result.warnings, ["Test Preset: sample s has an invalid loop and is played without looping"]);
});

test("address offsets move the sample range and are part of the sample name", () => {
    const result = convertInstrument([sample("s")], [zone(0, [[Generator.startAddrsOffset, 5], [Generator.endloopAddrsOffset, -10], [Generator.sampleModes, 1]])]);
    const [sound] = soundsOf(result);

    assert.match(sound.use, /^sf0_r32000_loop_o[0-9a-f]{8}\.aifc$/);
    assert.deepStrictEqual([sound.sample.start, sound.sample.end, sound.sample.loop], [5, 100, {start: 10, end: 80}]);
});

test("General MIDI presets become programs and the drum kit, other banks are ignored", () => {
    const sf2 = loadSoundFont({
        samples: [sample("s")],
        instruments: [{name: "i", zones: [zone(0)]}],
        presets: [
            {name: "Drums", bank: 128, program: 0, zones: [[[Generator.instrument, 0]]]},
            {name: "Choir Aahs", bank: 0, program: 52, zones: [[[Generator.instrument, 0]]]},
            {name: "Piano", bank: 0, program: 0, zones: [[[Generator.instrument, 0]]]},
            {name: "Piano 2", bank: 8, program: 0, zones: [[[Generator.instrument, 0]]]},
            {name: "Piano Copy", bank: 0, program: 0, zones: [[[Generator.instrument, 0]]]}
        ]
    });
    const result = Sf2Bank.convert(sf2);

    assert.deepStrictEqual(result.bank.instruments.map(i => i.name), ["p000_Piano", "p052_Choir_Aahs", "drums_Drums"]);
    assert.deepStrictEqual(result.bank.bank, {name: "SoundFontBank", sampleRate: 32000, instruments: [{program: 0, instrument: 0}, {program: 52, instrument: 1}], percussionDefault: 2});
    assert.deepStrictEqual(result.warnings, ["preset Piano Copy (bank 0, program 0) is a duplicate and is ignored"]);
});

/** Writes a type 0 MIDI file: a program change on channel 1, then a note on channel 1 and a note on channel 10 */
function writeTestMidi(program, note, drumNote) {
    const events = Buffer.from([
        0x00, 0xc0, program, 0x00, 0x90, note, 0x64, 0x00, 0x99, drumNote, 0x64,
        0x60, 0x80, note, 0x00, 0x00, 0x89, drumNote, 0x00, 0x00, 0xff, 0x2f, 0x00
    ]);
    const header = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, events.length]);
    const midiPath = path.join(tempDirectory(), "song.mid");
    fs.writeFileSync(midiPath, Buffer.concat([header, events]));
    return midiPath;
}

test("converted banks are filtered by Json2Ins and produce valid .ins files", () => {
    const sf2 = loadSoundFont({
        samples: [sample("piano"), sample("kick", {originalPitch: 36}), sample("organ")],
        instruments: [
            {name: "piano", zones: [zone(0)]},
            {name: "kick", zones: [zone(1, [[Generator.keyRange, {lo: 36, hi: 36}]])]},
            {name: "organ", zones: [zone(2)]}
        ],
        presets: [
            {name: "Standard", bank: 128, program: 0, zones: [[[Generator.instrument, 1]]]},
            {name: "Piano", bank: 0, program: 0, zones: [[[Generator.instrument, 0]]]},
            {name: "Organ", bank: 0, program: 19, zones: [[[Generator.instrument, 2]]]}
        ]
    });
    const result = Sf2Bank.convert(sf2);
    const json2ins = new Json2Ins(result.bank, {outputRate: 32000});
    json2ins.filterMidiFile(writeTestMidi(19, 60, 36));
    const ins = json2ins.toIns();

    // InsFile parses the .ins format accepted by BankCompiler
    const objects = InsFile.parse(ins).objects;
    assert.deepStrictEqual(objects.filter(o => o.type === "instrument").map(o => o.name), ["p019_Organ", "drums_Standard"]);
    assert.match(ins, /^    percussionDefault = drums_Standard;$/m);
    assert.match(ins, /^    instrument \[19\] = p019_Organ;$/m);
    assert.deepStrictEqual([...ins.matchAll(/use \("([^"]+)"\)/g)].map(m => m[1]).sort(), ["sf1_r32000.aifc", "sf2_r32000.aifc"]);
    assert.deepStrictEqual(json2ins.warnings, []);

    // a program the SoundFont does not define fails the build
    assert.throws(() => new Json2Ins(result.bank).filterMidiFile(writeTestMidi(40, 60, 36)), /song\.mid: program 40 is not in the instrument bank/);
});

const realSoundFont = process.env.FW64_TEST_SOUNDFONT;
const realSkipReason = realSoundFont ? false : "FW64_TEST_SOUNDFONT is not set";
const assetDir = path.join(__dirname, "..", "..", "..", "assets");
const exampleMusicBanks = {
    musicbank1: "music/bank1",
    musicbank2: "music/bank2",
    bomb_omb_music: "examples/collision_test/bomb_omb_battlefield/music"
};

test("a General MIDI SoundFont converts to instruments the binary search can play", {skip: realSkipReason}, () => {
    const result = Sf2Bank.convert(Sf2File.load(realSoundFont));

    assert.strictEqual(result.bank.bank.instruments.length, 128);
    assert.ok(Object.hasOwn(result.bank.bank, "percussionDefault"));

    for (let instrument = 0; instrument < result.bank.instruments.length; instrument++) {
        assertLookup(result, instrument, null);
    }

    console.log(`${path.basename(realSoundFont)}: ${result.bank.sounds.length} sounds, ${result.bank.envelopes.length} envelopes, ${result.samples.size} samples, ${result.warnings.length} warnings`);
});

test("the example songs play with a General MIDI SoundFont", {skip: realSkipReason}, () => {
    const sf2 = Sf2File.load(realSoundFont);
    const result = Sf2Bank.convert(sf2);
    const workDir = tempDirectory();

    for (const [bank, sourceDir] of Object.entries(exampleMusicBanks)) {
        const json2ins = new Json2Ins(result.bank, {outputRate: 32000});

        for (const file of fs.readdirSync(path.join(assetDir, sourceDir)).filter(f => f.endsWith(".mid")).sort()) {
            const type0Path = path.join(workDir, file);
            MidiType0.convertFile(path.join(assetDir, sourceDir, file), type0Path);
            json2ins.filterMidiFile(type0Path);
        }

        InsFile.parse(json2ins.toIns());

        // notes exceeding the maximum pitch depend on the SoundFont, GeneralUser GS 1.471 has none at the default rate cap
        if (sf2.info.name === "GeneralUser GS 1.471") {
            assert.deepStrictEqual(json2ins.warnings, [], bank);
        }
        else {
            json2ins.warnings.forEach(warning => console.log(`${bank}: ${warning}`));
        }
    }
});
