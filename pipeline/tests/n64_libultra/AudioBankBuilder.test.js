// Verifies the complete sound and music bank build chains against the reference outputs of the legacy audio container.
// Except for the SoundBankData test, these require the tools in the n64_libultra container and are skipped elsewhere.
//
// ffmpeg cannot reproduce the PCM produced by the legacy snd2aiff tool exactly, so sound banks are verified in two parts:
//   - the reference .aiff files are fed through the rest of the chain, which must produce byte-identical banks
//   - ffmpeg's PCM must be within 1 LSB and 128 samples of the reference
// The legacy container always declared banks as 44100 Hz, did not resample sound effects and did not retune keymaps, the
// comparisons with the reference outputs are made with an output rate of 44100 which reproduces this.  Encoding for the
// actual output rate is verified separately.  The legacy container also shared one envelope between all sounds, which
// faded every sound to silence over 4 seconds, the comparisons use the legacyEnvelope option which reproduces this.

const Aifc = require("../../n64_libultra/Aifc");
const AudioBankBuilder = require("../../n64_libultra/AudioBankBuilder");
const AudioTools = require("../../n64_libultra/AudioTools");
const N64Defs = require("../../n64_libultra/N64Defs");
const SoundBankData = require("../../n64_libultra/SoundBankData");
const { MidiFile } = require("../../n64_libultra/Midi");
const Reference = require("./ReferenceData");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const containerSkipReason = process.env.FW64_DOCKER_CONTAINER === "n64_libultra" ? false : "requires the n64_libultra container";

function workDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "fw64_audio_test_"));
}

function assertFileMatches(producedPath, referenceRelativePath) {
    const referencePath = Reference.referenceFile(referenceRelativePath);
    assert.ok(referencePath, `reference file ${referenceRelativePath} is not available`);
    assert.ok(fs.readFileSync(producedPath).equals(fs.readFileSync(referencePath)), `${path.basename(producedPath)} differs from reference`);
}

/** Returns the AIFF/AIFC chunks of a file, keyed by chunk id */
function aiffChunks(filePath) {
    const data = fs.readFileSync(filePath);
    const chunks = {};

    for (let offset = 12; offset + 8 <= data.length;) {
        const id = data.toString("latin1", offset, offset + 4);
        const size = data.readUInt32BE(offset + 4);
        const chunk = data.subarray(offset + 8, offset + 8 + size);
        // VADPCM codebook and loop data are stored in APPL chunks, key them by name
        chunks[id === "APPL" ? `APPL:${chunk.toString("latin1", 5, 5 + chunk[4])}` : id] = chunk;
        offset += 8 + size + (size & 1);
    }

    return chunks;
}

function aiffPcm(filePath) {
    const ssnd = aiffChunks(filePath).SSND;
    const pcm = ssnd.subarray(8 + ssnd.readUInt32BE(0));
    return Array.from({length: pcm.length / 2}, (_, i) => pcm.readInt16BE(i * 2));
}

function bankSampleRate(ctlPath) {
    // ALBankFile: s16 revision, s16 bank count, s32 bank offset -> ALBank: s16 instCount, u8 flags, u8 pad, s32 sampleRate
    const ctl = fs.readFileSync(ctlPath);
    return ctl.readInt32BE(ctl.readInt32BE(4) + 4);
}

function aiffInfo(filePath) {
    const comm = aiffChunks(filePath).COMM;
    // the sample rate is an 80 bit extended float, the rates used here are integers so only the exponent and the
    // high 32 bits of the mantissa are needed
    const exponent = (comm.readUInt16BE(8) & 0x7fff) - 16383;
    return {channels: comm.readInt16BE(0), sampleSize: comm.readInt16BE(6), sampleRate: Math.round(comm.readUInt32BE(10) * Math.pow(2, exponent - 31))};
}

test("SoundBankData matches the reference sound bank description", () => {
    for (const bank of Object.keys(Reference.bankSources.sound)) {
        const soundBankData = new SoundBankData(44100, {legacyEnvelope: true});
        for (const sound of Reference.bankContents("sound", bank)) {
            soundBankData.addSound(`${sound}.aifc`);
        }

        const reference = JSON.parse(fs.readFileSync(path.join(Reference.referenceDir, "sound", bank, "job", `${bank}.json`), "utf8"));
        assert.deepStrictEqual(soundBankData.data, reference, bank);
    }

    assert.strictEqual(new SoundBankData(22050).data.bank.sampleRate, 22050);
});

test("SoundBankData gives each sound an envelope which holds full volume for its duration", () => {
    const soundBankData = new SoundBankData(32000);
    soundBankData.addSound("a.aifc", 1500000);
    soundBankData.addSound("b.aifc", 250000);

    const data = soundBankData.data;
    assert.deepStrictEqual(data.envelopes, [
        {name: "se_env0", attackTime: 0, attackVolume: 127, decayTime: 1500000, decayVolume: 127, releaseTime: SoundBankData.SoundReleaseTime},
        {name: "se_env1", attackTime: 0, attackVolume: 127, decayTime: 250000, decayVolume: 127, releaseTime: SoundBankData.SoundReleaseTime}
    ]);
    assert.strictEqual(SoundBankData.SoundReleaseTime, 20000);
    assert.deepStrictEqual(data.sounds.map(sound => sound.envelope), [0, 1]);
    assert.deepStrictEqual(data.instruments[0].sounds, [0, 1]);
});

test("SoundBankData rejects durations which do not fit an envelope", () => {
    for (const duration of [undefined, -1, 1.5, 0x80000000]) {
        assert.throws(() => new SoundBankData(32000).addSound("a.aifc", duration), /duration/);
    }

    // the maximum s32 decay time is accepted
    new SoundBankData(32000).addSound("a.aifc", 0x7fffffff);
});

test("soundDuration measures whole VADPCM frames at the output rate", () => {
    // 3 whole frames (48 samples) and a partial frame which the synthesizer does not play
    const aifc = {soundData: Buffer.alloc(9 * 3 + 4)};
    assert.strictEqual(AudioBankBuilder.soundDuration(aifc, 32000), 1500);
    // 48 samples at 22050 Hz is 2176.87... microseconds, rounded up
    assert.strictEqual(AudioBankBuilder.soundDuration(aifc, 22050), 2177);
});

for (const [bank, sourceDir] of Object.entries(Reference.bankSources.sound)) {
    const job = `sound/${bank}/job`;

    test(`sound bank ${bank} built from reference .aiff files matches reference`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();

        // replace the ffmpeg conversion with the reference .aiff file produced by snd2aiff
        const convertToAiff = async (sourcePath, aiffPath) => {
            const referenceAiff = Reference.referenceFile(`${job}/${path.basename(aiffPath)}`);
            assert.ok(referenceAiff, `reference ${path.basename(aiffPath)} is not available, it is stored in _local: rerun generate_reference.sh`);
            fs.copyFileSync(referenceAiff, aiffPath);
        };

        const options = {outputRate: 44100, convertToAiff: convertToAiff, legacyEnvelope: true};
        const result = await AudioBankBuilder.buildSoundBank(path.join(Reference.assetDir, sourceDir), bank, workDir, options);
        assert.deepStrictEqual(result.sounds, Reference.bankContents("sound", bank));

        for (const sound of result.sounds) {
            // tabledesign.exe wrote CRLF line endings
            const referenceTable = fs.readFileSync(Reference.referenceFile(`${job}/${sound}.table`), "utf8").replaceAll("\r\n", "\n");
            assert.strictEqual(fs.readFileSync(path.join(workDir, `${sound}.table`), "utf8"), referenceTable, `${sound}.table`);

            // ADPCMENC.EXE filled the INST chunk with uninitialized memory, all other chunks must match
            const produced = aiffChunks(path.join(workDir, `${sound}.aifc`));
            const reference = aiffChunks(Reference.referenceFile(`${job}/${sound}.aifc`));
            delete produced.INST;
            delete reference.INST;
            assert.deepStrictEqual(produced, reference, `${sound}.aifc`);
        }

        assertFileMatches(path.join(workDir, `${bank}.ins`), `${job}/${bank}.ins`);
        assertFileMatches(result.ctlPath, `sound/${bank}/${bank}.ctl`);
        assert.strictEqual(Reference.sha256(fs.readFileSync(result.tblPath)), Reference.referenceSha256(`sound/${bank}/${bank}.tbl`), "tbl");
    });

    test(`sound bank ${bank} ffmpeg conversion is within tolerance of snd2aiff`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();

        for (const sound of Reference.bankContents("sound", bank)) {
            // snd2aiff kept the sample rate of the source file
            const producedPath = path.join(workDir, `${sound}.aiff`);
            await AudioTools.convertToAiff(path.join(Reference.assetDir, sourceDir, `${sound}.ogg`), producedPath, null);
            const referencePath = Reference.referenceFile(`${job}/${sound}.aiff`);
            assert.ok(referencePath, `reference ${sound}.aiff is not available, it is stored in _local: rerun generate_reference.sh`);

            const producedInfo = aiffInfo(producedPath);
            assert.deepStrictEqual(producedInfo, aiffInfo(referencePath), `${sound}.aiff format`);
            assert.deepStrictEqual(producedInfo, {channels: 1, sampleSize: 16, sampleRate: producedInfo.sampleRate});

            const produced = aiffPcm(producedPath);
            const reference = aiffPcm(referencePath);
            assert.ok(Math.abs(produced.length - reference.length) <= 128, `${sound}: ${produced.length} samples, reference ${reference.length}`);

            let maxDifference = 0;
            for (let i = 0; i < Math.min(produced.length, reference.length); i++) {
                maxDifference = Math.max(maxDifference, Math.abs(produced[i] - reference[i]));
            }
            assert.ok(maxDifference <= 1, `${sound}: maximum sample difference ${maxDifference}`);
        }
    });
}

for (const [bank, sourceDir] of Object.entries(Reference.bankSources.sound)) {
    test(`sound bank ${bank} is resampled to the audio output rate`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();
        const result = await AudioBankBuilder.buildSoundBank(path.join(Reference.assetDir, sourceDir), bank, workDir);
        const sampleRate = N64Defs.AudioOutputRate;

        // the sound player plays sounds at a pitch of 1.0, which consumes samples at the output rate set by nuAuInit
        assert.strictEqual(sampleRate, 32000);
        assert.strictEqual(bankSampleRate(result.ctlPath), sampleRate);

        for (const sound of result.sounds) {
            const info = aiffInfo(path.join(workDir, `${sound}.aiff`));
            assert.deepStrictEqual(info, {channels: 1, sampleSize: 16, sampleRate: sampleRate}, `${sound}.aiff format`);

            // the duration must be preserved: compare against the reference length scaled to the new rate, allowing
            // for the 128 samples which ffmpeg trims from the end of some files
            const referencePath = Reference.referenceFile(`sound/${bank}/job/${sound}.aiff`);
            assert.ok(referencePath, `reference ${sound}.aiff is not available, it is stored in _local: rerun generate_reference.sh`);
            const ratio = sampleRate / aiffInfo(referencePath).sampleRate;
            const expected = aiffPcm(referencePath).length * ratio;
            const produced = aiffPcm(path.join(workDir, `${sound}.aiff`)).length;
            assert.ok(Math.abs(produced - expected) <= 128 * ratio + 2, `${sound}: ${produced} samples, expected about ${Math.round(expected)}`);
        }
    });
}

/** Returns the ALEnvelope of each sound in the first instrument of the first bank in a .ctl file */
function ctlSoundEnvelopes(ctlPath) {
    const ctl = fs.readFileSync(ctlPath);
    // ALBank: s16 instCount, u8 flags, u8 pad, s32 sampleRate, s32 percussion, s32 instArray[]
    const instrumentOffset = ctl.readInt32BE(ctl.readInt32BE(4) + 12);
    const soundCount = ctl.readInt16BE(instrumentOffset + 14);
    const envelopes = [];

    for (let i = 0; i < soundCount; i++) {
        // ALSound: s32 envelope, s32 keyMap, s32 wavetable, ...
        const envelopeOffset = ctl.readInt32BE(ctl.readInt32BE(instrumentOffset + 16 + i * 4));
        // ALEnvelope: s32 attackTime, s32 decayTime, s32 releaseTime, u8 attackVolume, u8 decayVolume
        envelopes.push({
            attackTime: ctl.readInt32BE(envelopeOffset),
            decayTime: ctl.readInt32BE(envelopeOffset + 4),
            releaseTime: ctl.readInt32BE(envelopeOffset + 8),
            attackVolume: ctl.readUInt8(envelopeOffset + 12),
            decayVolume: ctl.readUInt8(envelopeOffset + 13)
        });
    }

    return envelopes;
}

test("sound bank envelopes hold full volume for the length of each sound", {skip: containerSkipReason}, async () => {
    const workDir = workDirectory();
    const result = await AudioBankBuilder.buildSoundBank(path.join(Reference.assetDir, Reference.bankSources.sound.soundbank1), "envelope_test", workDir);
    const envelopes = ctlSoundEnvelopes(result.ctlPath);
    assert.strictEqual(envelopes.length, result.sounds.length);

    result.sounds.forEach((sound, i) => {
        const sampleCount = Math.floor(Aifc.load(path.join(workDir, `${sound}.aifc`)).soundData.length / 9) * 16;
        const expected = {attackTime: 0, decayTime: Math.ceil(sampleCount * 1000000 / N64Defs.AudioOutputRate), releaseTime: 20000, attackVolume: 127, decayVolume: 127};
        assert.deepStrictEqual(envelopes[i], expected, sound);
        assert.ok(expected.decayTime > 0, sound);
    });
});

test("sound bank output rate option sets the encoded sample rate", {skip: containerSkipReason}, async () => {
    const workDir = workDirectory();
    const result = await AudioBankBuilder.buildSoundBank(path.join(Reference.assetDir, Reference.bankSources.sound.bomb_omb_sounds), "rate_test", workDir, {outputRate: 16000});

    assert.strictEqual(bankSampleRate(result.ctlPath), 16000);
    assert.strictEqual(aiffInfo(path.join(workDir, "teleport.aiff")).sampleRate, 16000);
});

test("invalid output rates are rejected", async () => {
    for (const outputRate of [0, -22050, 22050.5, "22050"]) {
        await assert.rejects(AudioBankBuilder.buildSoundBank(path.join(Reference.assetDir, Reference.bankSources.sound.bomb_omb_sounds), "rate_test", workDirectory(), {outputRate: outputRate}), /outputRate/);
        await assert.rejects(AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, Reference.bankSources.music.bomb_omb_music), "rate_test", workDirectory(), "/nonexistent", {outputRate: outputRate}), /outputRate/);
    }
});

for (const [bank, sourceDir] of Object.entries(Reference.bankSources.music)) {
    const job = `music/${bank}/job`;

    test(`music bank ${bank} matches reference`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();
        // the legacy tools kept program changes on the percussion channel, and only included instruments which play notes
        const options = {keepPercussionProgramChanges: true, includeAllSelectedInstruments: false, outputRate: 44100};
        const result = await AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, sourceDir), bank, workDir, AudioBankBuilder.generalMidiDirectory(), options);
        assert.deepStrictEqual(result.songs, Reference.bankContents("music", bank));

        for (const song of result.songs) {
            assertFileMatches(path.join(workDir, `${song}.mid`), `${job}/${song}.mid`);
            assertFileMatches(path.join(workDir, `${song}.cmp`), `${job}/${song}.cmp`);
        }

        assertFileMatches(path.join(workDir, `${bank}.ins`), `${job}/${bank}.ins`);
        assertFileMatches(result.sbkPath, `music/${bank}/${bank}.sbk`);
        assertFileMatches(result.ctlPath, `music/${bank}/${bank}.ctl`);
        assert.strictEqual(Reference.sha256(fs.readFileSync(result.tblPath)), Reference.referenceSha256(`music/${bank}/${bank}.tbl`), "tbl");
    });
}

for (const [bank, sourceDir] of Object.entries(Reference.bankSources.music)) {
    test(`music bank ${bank} plays percussion with the drum kit`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();
        const result = await AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, sourceDir), bank, workDir, AudioBankBuilder.generalMidiDirectory());

        for (const song of result.songs) {
            const events = MidiFile.load(path.join(workDir, `${song}.mid`)).tracks[0];
            assert.ok(!events.some(event => event.isChannelEvent && event.isProgramChange && event.channel === 9), `${song} percussion program change`);
        }

        const ins = fs.readFileSync(path.join(workDir, `${bank}.ins`), "utf8");
        assert.match(ins, /^    percussionDefault = Standard_Kit;$/m);
    });

    test(`music bank ${bank} is tuned for the audio output rate`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();
        const result = await AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, sourceDir), bank, workDir, AudioBankBuilder.generalMidiDirectory());
        assert.strictEqual(bankSampleRate(result.ctlPath), N64Defs.AudioOutputRate);
        // the General MIDI bank is tuned for 44100 Hz: +555 cents is written as keyBase - 6, detune - 45
        assert.match(fs.readFileSync(path.join(workDir, `${bank}.ins`), "utf8"), /^    detune = -45;$/m);
    });

    test(`music bank ${bank} has an instrument for every program change`, {skip: containerSkipReason}, async () => {
        const workDir = workDirectory();
        const result = await AudioBankBuilder.buildMusicBank(path.join(Reference.assetDir, sourceDir), bank, workDir, AudioBankBuilder.generalMidiDirectory());
        const instruments = Reference.ctlInstruments(fs.readFileSync(result.ctlPath));

        for (const song of result.songs) {
            for (const program of Reference.selectedPrograms(MidiFile.load(path.join(workDir, `${song}.mid`)))) {
                assert.ok(program >= instruments.length || instruments[program] !== null, `${song}: program ${program} has no instrument`);
            }
        }
    });
}

test("tool failures are reported", {skip: containerSkipReason}, async () => {
    await assert.rejects(AudioTools.tableDesign("/nonexistent.aiff", path.join(workDirectory(), "out.table")));
    await assert.rejects(AudioTools.midiCompress("/nonexistent.mid", path.join(workDirectory(), "out.cmp")));
});
