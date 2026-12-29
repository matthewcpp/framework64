// Runs the complete n64_libultra asset pipeline for the audio_banks example and checks the audio outputs: bank files,
// headers and the asset bundle wrapping.  Requires the n64_libultra container and is skipped elsewhere.
// The example's music banks use a SoundFont downloaded from a URL.  The tests never download it: the General MIDI test
// removes the SoundFont from a copy of the manifest, and the SoundFont test, which also requires FW64_TEST_SOUNDFONT to
// be set to the path of a SoundFont, replaces the URL with that file.

const AudioBankBuilder = require("../../n64_libultra/AudioBankBuilder");
const Reference = require("./ReferenceData");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const containerSkipReason = process.env.FW64_DOCKER_CONTAINER === "n64_libultra" ? false : "requires the n64_libultra container";
const exampleManifest = path.join(__dirname, "..", "..", "..", "examples", "audio_banks", "assets.json");
const testSoundFont = process.env.FW64_TEST_SOUNDFONT;
const soundFontSkipReason = containerSkipReason || (testSoundFont ? false : "FW64_TEST_SOUNDFONT is not set");

/** Writes a copy of the example manifest with each music bank changed by updateMusicBank, and returns its path */
function exampleManifestCopy(updateMusicBank) {
    const manifest = JSON.parse(fs.readFileSync(exampleManifest, "utf8"));
    manifest.musicBanks.forEach(updateMusicBank);

    const manifestPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_test_")), "assets.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 4));
    return manifestPath;
}

/** Bank files written by SoundBank.writeFile: u32 count, u32 ctl size, then the .ctl and .tbl data */
function parseBankFile(data) {
    const ctlSize = data.readUInt32BE(4);
    return {count: data.readUInt32BE(0), ctl: data.subarray(8, 8 + ctlSize), tbl: data.subarray(8 + ctlSize)};
}

function expectedHeader(prefix, names) {
    const defines = names.map((name, index) => `#define ${`${prefix}_${name}`.replaceAll(" ", "_").replaceAll("-", "_").replaceAll(".", "_")} ${index}\n`);
    return "#pragma once\n\n" + defines.join("");
}

test("audio_banks example pipeline produces the expected audio outputs", {skip: containerSkipReason}, async () => {
    const Pipeline = require("../../Pipeline");
    const outputDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_test_")), "assets");

    const manifest = exampleManifestCopy(musicBank => {
        delete musicBank.soundFont;
        delete musicBank.maxSampleRate;
    });

    await Pipeline.prepareAssets(manifest, Reference.assetDir, "n64_libultra", outputDir, null);

    const includeDir = path.join(outputDir, "include", "assets");

    for (const bank of ["soundbank1", "soundbank2"]) {
        // sound sample data comes from ffmpeg and is not identical to the reference, see AudioBankBuilder.test.js
        const sounds = Reference.bankContents("sound", bank);
        const soundBank = parseBankFile(fs.readFileSync(path.join(outputDir, `${bank}.soundbank`)));
        assert.strictEqual(soundBank.count, sounds.length, `${bank} sound count`);
        assert.strictEqual(soundBank.ctl.readUInt16BE(0), 0x4231, `${bank} ctl revision`);
        // sounds are encoded at the audio output rate
        assert.strictEqual(soundBank.ctl.readInt32BE(soundBank.ctl.readInt32BE(4) + 4), 32000, `${bank} sample rate`);
        assert.strictEqual(fs.readFileSync(path.join(includeDir, `sound_bank_${bank}.h`), "utf8"), expectedHeader(`sound_bank_${bank}`, sounds));
    }

    for (const bank of ["musicbank1", "musicbank2"]) {
        const songs = Reference.bankContents("music", bank);

        // the music bank contents are verified against the legacy references in AudioBankBuilder.test.js, here the
        // pipeline output is compared with the builder to verify the processor and asset bundle
        const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_test_"));
        const expected = await AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, Reference.bankSources.music[bank]), bank, workDir, AudioBankBuilder.generalMidiDirectory());
        assert.deepStrictEqual(expected.songs, songs);

        const instrumentBank = parseBankFile(fs.readFileSync(path.join(outputDir, `${bank}.instrumentbank`)));
        assert.strictEqual(instrumentBank.count, 0);
        assert.ok(instrumentBank.ctl.equals(fs.readFileSync(expected.ctlPath)), `${bank} ctl`);
        assert.ok(instrumentBank.tbl.equals(fs.readFileSync(expected.tblPath)), `${bank} tbl`);

        const musicBank = fs.readFileSync(path.join(outputDir, `${bank}.musicbank`));
        const expectedSbk = fs.readFileSync(expected.sbkPath);
        assert.strictEqual(musicBank.readUInt32BE(0), songs.length, `${bank} song count`);
        assert.strictEqual(musicBank.readUInt32BE(8), expectedSbk.length, `${bank} sbk size`);
        assert.strictEqual(musicBank.readUInt32BE(12), 0, `${bank} type is MIDI`);
        assert.ok(musicBank.subarray(16).equals(expectedSbk), `${bank} sbk`);

        assert.strictEqual(fs.readFileSync(path.join(includeDir, `music_bank_${bank}.h`), "utf8"), expectedHeader(`music_bank_${bank}`, songs));
        assert.match(fs.readFileSync(path.join(outputDir, `${bank}.report.txt`), "utf8"), /^Instruments: N64 General MIDI bank$/m);
    }
});

test("audio_banks example pipeline builds its music banks from a SoundFont", {skip: soundFontSkipReason}, async () => {
    const Pipeline = require("../../Pipeline");
    const outputDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_test_")), "assets");
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_cache_"));
    const exampleBanks = new Map(JSON.parse(fs.readFileSync(exampleManifest, "utf8")).musicBanks.map(bank => [bank.name, bank]));

    // soundFont values are relative to the asset directory
    const manifest = exampleManifestCopy(musicBank => {
        musicBank.soundFont = path.relative(Reference.assetDir, path.resolve(testSoundFont));
    });

    await Pipeline.prepareAssets(manifest, Reference.assetDir, "n64_libultra", outputDir, null, cacheDir);

    const includeDir = path.join(outputDir, "include", "assets");

    for (const bank of ["musicbank1", "musicbank2"]) {
        const songs = Reference.bankContents("music", bank);
        const maxSampleRate = exampleBanks.get(bank).maxSampleRate ?? null;

        // building the bank again uses the samples encoded by the pipeline, and produces the same bank
        const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_test_"));
        const options = {soundFont: {path: path.resolve(testSoundFont), cacheDirectory: cacheDir, maxSampleRate: maxSampleRate}};
        const expected = await AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, Reference.bankSources.music[bank]), bank, workDir, null, options);
        assert.deepStrictEqual(expected.songs, songs);
        assert.strictEqual(expected.samples.encoded, 0, `${bank} samples are cached`);
        assert.ok(expected.samples.cached > 0, `${bank} uses SoundFont samples`);

        const instrumentBank = parseBankFile(fs.readFileSync(path.join(outputDir, `${bank}.instrumentbank`)));
        assert.strictEqual(instrumentBank.ctl.readUInt16BE(0), 0x4231, `${bank} ctl revision`);
        assert.ok(instrumentBank.ctl.equals(fs.readFileSync(expected.ctlPath)), `${bank} ctl`);
        assert.ok(instrumentBank.tbl.equals(fs.readFileSync(expected.tblPath)), `${bank} tbl`);

        // samples are encoded at no more than the bank's maximum rate, which is part of their file names
        const ins = fs.readFileSync(path.join(workDir, `${bank}.ins`), "utf8");
        for (const match of ins.matchAll(/use \("sf[\d_]+_r(\d+)/g)) {
            assert.ok(Number(match[1]) <= (maxSampleRate ?? 32000), `${bank} sample rate ${match[1]}`);
        }

        assert.strictEqual(fs.readFileSync(path.join(includeDir, `music_bank_${bank}.h`), "utf8"), expectedHeader(`music_bank_${bank}`, songs));
        assert.match(fs.readFileSync(path.join(outputDir, `${bank}.report.txt`), "utf8"), /^Instruments: SoundFont /m);
    }
});
