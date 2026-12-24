// Runs the complete n64_libultra asset pipeline for the audio_banks example and checks the audio outputs against the
// reference outputs of the legacy audio container.  Requires the n64_libultra container and is skipped elsewhere.

const Reference = require("./ReferenceData");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const containerSkipReason = process.env.FW64_DOCKER_CONTAINER === "n64_libultra" ? false : "requires the n64_libultra container";
const exampleManifest = path.join(__dirname, "..", "..", "..", "examples", "audio_banks", "assets.json");

function readReference(relativePath) {
    return fs.readFileSync(Reference.referenceFile(relativePath));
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

test("audio_banks example pipeline output matches reference", {skip: containerSkipReason}, async () => {
    const Pipeline = require("../../Pipeline");
    const outputDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fw64_pipeline_test_")), "assets");

    await Pipeline.prepareAssets(exampleManifest, Reference.assetDir, "n64_libultra", outputDir, null);

    const includeDir = path.join(outputDir, "include", "assets");

    for (const bank of ["soundbank1", "soundbank2"]) {
        // sound sample data comes from ffmpeg and is not identical to the reference, see AudioBankBuilder.test.js
        const sounds = Reference.bankContents("sound", bank);
        const soundBank = parseBankFile(fs.readFileSync(path.join(outputDir, `${bank}.soundbank`)));
        assert.strictEqual(soundBank.count, sounds.length, `${bank} sound count`);
        assert.strictEqual(soundBank.ctl.readUInt16BE(0), 0x4231, `${bank} ctl revision`);
        // the example manifest does not specify a sample rate, so the default is used
        assert.strictEqual(soundBank.ctl.readInt32BE(soundBank.ctl.readInt32BE(4) + 4), 22050, `${bank} sample rate`);
        assert.strictEqual(fs.readFileSync(path.join(includeDir, `sound_bank_${bank}.h`), "utf8"), expectedHeader(`sound_bank_${bank}`, sounds));
    }

    for (const bank of ["musicbank1", "musicbank2"]) {
        const songs = Reference.bankContents("music", bank);

        const instrumentBank = parseBankFile(fs.readFileSync(path.join(outputDir, `${bank}.instrumentbank`)));
        assert.strictEqual(instrumentBank.count, 0);
        assert.ok(instrumentBank.ctl.equals(readReference(`music/${bank}/${bank}.ctl`)), `${bank} ctl`);
        assert.strictEqual(Reference.sha256(instrumentBank.tbl), Reference.referenceSha256(`music/${bank}/${bank}.tbl`), `${bank} tbl`);

        const musicBank = fs.readFileSync(path.join(outputDir, `${bank}.musicbank`));
        const referenceSbk = readReference(`music/${bank}/${bank}.sbk`);
        assert.strictEqual(musicBank.readUInt32BE(0), songs.length, `${bank} song count`);
        assert.strictEqual(musicBank.readUInt32BE(8), referenceSbk.length, `${bank} sbk size`);
        assert.ok(musicBank.subarray(12).equals(referenceSbk), `${bank} sbk`);

        assert.strictEqual(fs.readFileSync(path.join(includeDir, `music_bank_${bank}.h`), "utf8"), expectedHeader(`music_bank_${bank}`, songs));
    }
});
