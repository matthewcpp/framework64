// Verifies recorded music banks: the bank type check shared by both platforms, the manifest options, the .musicbank
// header, the track length limit and the track defines.  The bank build tests encode ffmpeg-generated tones and
// require the n64_libultra container, they are skipped elsewhere.

const Aifc = require("../../n64_libultra/Aifc");
const AudioBankBuilder = require("../../n64_libultra/AudioBankBuilder");
const AudioHeader = require("../../AudioHeader");
const DesktopMusicBankProcessor = require("../../desktop/MusicBankProcessor");
const MusicBankProcessor = require("../../n64_libultra/MusicBankProcessor");
const MusicBankType = require("../../MusicBankType");
const N64Defs = require("../../n64_libultra/N64Defs");

const { test } = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const containerSkipReason = process.env.FW64_DOCKER_CONTAINER === "n64_libultra" ? false : "requires the n64_libultra container";

function tempDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "fw64_recorded_music_test_"));
}

/** Creates a directory containing empty files with the supplied names */
function directoryWithFiles(files) {
    const directory = tempDirectory();

    for (const file of files) {
        fs.writeFileSync(path.join(directory, file), "");
    }

    return directory;
}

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

test("music bank type is detected from the files in the bank directory", () => {
    assert.strictEqual(MusicBankType.detect(directoryWithFiles(["a.mid", "b.midi"]), "bank"), MusicBankType.Midi);
    assert.strictEqual(MusicBankType.detect(directoryWithFiles(["a.ogg", "b.ogg", "notes.txt"]), "bank"), MusicBankType.Recorded);

    // desktop alternatives of MIDI files are not recorded tracks
    assert.strictEqual(MusicBankType.detect(directoryWithFiles(["a.mid", "a.desktop_ogg"]), "bank"), MusicBankType.Midi);

    assert.throws(() => MusicBankType.detect(directoryWithFiles(["a.mid", "b.ogg"]), "bank"), /Music bank bank: a music bank holds either MIDI files or recorded tracks/);
    assert.throws(() => MusicBankType.detect(directoryWithFiles(["a.midi", "b.ogg"]), "bank"), /either MIDI files or recorded tracks/);
    assert.throws(() => MusicBankType.detect(directoryWithFiles([]), "bank"), /no MIDI files \(\.mid, \.midi\) or recorded tracks \(\.ogg\) found/);
    assert.throws(() => MusicBankType.detect(directoryWithFiles(["a.desktop_ogg", "notes.txt"]), "bank"), /no MIDI files/);
});

test("music file extensions are compared case independently", () => {
    assert.strictEqual(MusicBankType.detect(directoryWithFiles(["a.MID", "b.Midi"]), "bank"), MusicBankType.Midi);
    assert.strictEqual(MusicBankType.detect(directoryWithFiles(["a.OGG", "b.Ogg"]), "bank"), MusicBankType.Recorded);
    assert.throws(() => MusicBankType.detect(directoryWithFiles(["a.MID", "b.OGG"]), "bank"), /either MIDI files or recorded tracks/);

    assert.deepStrictEqual(AudioBankBuilder.soundFiles(directoryWithFiles(["a.ogg", "b.OGG", "c.Wav", "d.txt"])), ["a.ogg", "b.OGG", "c.Wav"]);
    assert.deepStrictEqual(AudioBankBuilder.soundFiles(directoryWithFiles(["a.ogg", "b.OGG", "c.wav"]), MusicBankType.RecordedFileTypes), ["a.ogg", "b.OGG"]);
});

test("the desktop pipeline rejects a music bank mixing MIDI files and recorded tracks", async () => {
    const outputDirectory = tempDirectory();
    const processor = new DesktopMusicBankProcessor({assetDirectory: directoryWithFiles(["a.mid", "b.ogg"]), outputDirectory: outputDirectory});

    await assert.rejects(processor.process({name: "bank", dir: "."}), /either MIDI files or recorded tracks/);
    // nothing is written for the rejected bank
    assert.deepStrictEqual(fs.readdirSync(outputDirectory), []);
});

test("the recorded music bank sample rate defaults to 22050 and is validated", async () => {
    const processor = new MusicBankProcessor({});

    const defaults = await captureConsole(() => processor._recordedOptions({name: "bank"}));
    assert.deepStrictEqual(defaults.result, {sampleRate: 22050});
    assert.deepStrictEqual(defaults.warnings, []);

    assert.deepStrictEqual(processor._recordedOptions({name: "bank", sampleRate: 16000}), {sampleRate: 16000});
    assert.deepStrictEqual(processor._recordedOptions({name: "bank", sampleRate: N64Defs.AudioOutputRate}), {sampleRate: 32000});

    for (const sampleRate of [0, -22050, 22050.5, "22050", N64Defs.AudioOutputRate + 1, 44100]) {
        assert.throws(() => processor._recordedOptions({name: "bank", sampleRate: sampleRate}), /Music bank bank: sampleRate must be an integer from 1 to the audio output rate \(32000\)/);
    }
});

test("SoundFont options on a recorded music bank are ignored with a warning", async () => {
    const processor = new MusicBankProcessor({});
    const {result, warnings} = await captureConsole(() => processor._recordedOptions({name: "bank", soundFont: "font.sf2", maxSampleRate: 22050, maxReleaseTime: 1}));

    assert.deepStrictEqual(result, {sampleRate: 22050});
    assert.deepStrictEqual(warnings, [
        "Music bank bank warning: soundFont does not apply to recorded music banks and is ignored",
        "Music bank bank warning: maxSampleRate does not apply to recorded music banks and is ignored",
        "Music bank bank warning: maxReleaseTime does not apply to recorded music banks and is ignored"
    ]);
});

test("sampleRate on a MIDI music bank is ignored with a warning", async () => {
    const processor = new MusicBankProcessor({});
    const {result, warnings} = await captureConsole(() => processor._instrumentOptions({name: "bank", sampleRate: 22050}));

    assert.deepStrictEqual(result, {});
    assert.deepStrictEqual(warnings, ["Music bank bank warning: sampleRate only applies to recorded music banks and is ignored"]);
});

test("the .musicbank header holds the track count, instrument bank, sequence bank size and type", () => {
    const midi = MusicBankProcessor.musicBankHeader(3, 7, 0x1234, MusicBankType.Midi);
    assert.ok(midi.equals(Buffer.from([0, 0, 0, 3, 0, 0, 0, 7, 0, 0, 0x12, 0x34, 0, 0, 0, 0])));

    const recorded = MusicBankProcessor.musicBankHeader(2, 5, 0, MusicBankType.Recorded);
    assert.ok(recorded.equals(Buffer.from([0, 0, 0, 2, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 1])));

    assert.throws(() => MusicBankProcessor.musicBankHeader(1, 0, 0, "mp3"), /Unknown music bank type: mp3/);
});

test("recorded tracks are limited to 35 minutes", () => {
    assert.strictEqual(AudioBankBuilder.MaxRecordedTrackSeconds, 35 * 60);

    for (const sampleRate of [22050, 32000, 11025]) {
        // the synthesizer plays whole 16 sample frames, the longest track allowed is the last whole frame within the limit
        const longest = Math.floor(AudioBankBuilder.MaxRecordedTrackSeconds * sampleRate / 16) * 16;
        AudioBankBuilder.validateSoundLength("track.ogg", longest, sampleRate, AudioBankBuilder.MaxRecordedTrackSeconds);

        assert.throws(() => AudioBankBuilder.validateSoundLength("track.ogg", longest + 16, sampleRate, AudioBankBuilder.MaxRecordedTrackSeconds),
            /track\.ogg: length of 2100\.0 seconds is longer than the limit of 2100 seconds/);
    }

    // the limit applies to the playing time: decayTime / pitch, which the sound player caps at INT_MAX microseconds
    const longest = Math.floor(AudioBankBuilder.MaxRecordedTrackSeconds * 22050 / 16) * 16;
    const decayTime = Math.ceil(longest * 1000000 / N64Defs.AudioOutputRate);
    assert.ok(decayTime / (22050 / N64Defs.AudioOutputRate) <= 0x7fffffff);
});

test("recorded track defines match on N64 and desktop", async () => {
    const files = ["0_scale.ogg", "1 stereo.OGG", "2.intro-theme.ogg", "notes.txt"];
    const assetDirectory = directoryWithFiles(files);

    // desktop copies the tracks, which needs no tools
    const desktopInclude = tempDirectory();
    const desktop = new DesktopMusicBankProcessor({
        assetDirectory: assetDirectory,
        outputDirectory: tempDirectory(),
        includeDirectory: desktopInclude,
        assetBundle: {addMusicBank: () => {}}
    });
    await captureConsole(() => desktop.process({name: "bank", dir: "."}));

    // N64 includes the files selected by buildRecordedMusicBank, in the same order
    const n64Include = tempDirectory();
    const result = {files: AudioBankBuilder.soundFiles(assetDirectory, MusicBankType.RecordedFileTypes)};
    AudioHeader.writeMusicBankHeader(MusicBankProcessor.trackFiles(MusicBankType.Recorded, result), "bank", n64Include);

    const header = fs.readFileSync(path.join(n64Include, "music_bank_bank.h"), "utf8");
    assert.strictEqual(header, fs.readFileSync(path.join(desktopInclude, "music_bank_bank.h"), "utf8"));
    assert.strictEqual(header, "#pragma once\n\n#define music_bank_bank_0_scale 0\n#define music_bank_bank_1_stereo 1\n#define music_bank_bank_2_intro_theme 2\n");

    // MIDI banks keep the song names, which have no extension
    assert.deepStrictEqual(MusicBankProcessor.trackFiles(MusicBankType.Midi, {songs: ["a", "b.c"]}), ["a.mid", "b.c.mid"]);
});

/** Writes a stereo .ogg file of a tone with the supplied frequencies in each channel */
function writeTone(filePath, seconds, leftFrequency, rightFrequency) {
    execFileSync("ffmpeg", [
        "-v", "error", "-y",
        "-f", "lavfi", "-i", `aevalsrc=0.5*sin(${leftFrequency}*2*PI*t)|0.5*sin(${rightFrequency}*2*PI*t):s=44100:d=${seconds}`,
        "-c:a", "libvorbis", filePath
    ]);
}

function writeTestTracks(directory = tempDirectory()) {
    fs.mkdirSync(directory, {recursive: true});
    // listed out of order to verify that tracks are sorted
    writeTone(path.join(directory, "1_high.ogg"), 1, 880, 880);
    writeTone(path.join(directory, "0_low.ogg"), 2, 220, 330);
    fs.writeFileSync(path.join(directory, "notes.txt"), "not a track");
    return directory;
}

function bankSampleRate(ctl) {
    // ALBankFile: s16 revision, s16 bank count, s32 bank offset -> ALBank: s16 instCount, u8 flags, u8 pad, s32 sampleRate
    return ctl.readInt32BE(ctl.readInt32BE(4) + 4);
}

/** Returns the decay time of each sound in the first instrument of the first bank in a .ctl file */
function soundDecayTimes(ctl) {
    // ALBank: s16 instCount, u8 flags, u8 pad, s32 sampleRate, s32 percussion, s32 instArray[]
    const instrumentOffset = ctl.readInt32BE(ctl.readInt32BE(4) + 12);
    const soundCount = ctl.readInt16BE(instrumentOffset + 14);

    // ALSound: s32 envelope, ... -> ALEnvelope: s32 attackTime, s32 decayTime
    return Array.from({length: soundCount}, (_, i) => ctl.readInt32BE(ctl.readInt32BE(ctl.readInt32BE(instrumentOffset + 16 + i * 4)) + 4));
}

/** Returns the channel count and sample rate of an AIFF file */
function aiffFormat(filePath) {
    const data = fs.readFileSync(filePath);

    for (let offset = 12; offset + 8 <= data.length;) {
        const size = data.readUInt32BE(offset + 4);

        if (data.toString("latin1", offset, offset + 4) === "COMM") {
            const comm = data.subarray(offset + 8);
            // the sample rate is an 80 bit extended float, only the exponent and high 32 bits of the mantissa are needed
            const exponent = (comm.readUInt16BE(8) & 0x7fff) - 16383;
            return {channels: comm.readInt16BE(0), sampleRate: Math.round(comm.readUInt32BE(10) * Math.pow(2, exponent - 31))};
        }

        offset += 8 + size + (size & 1);
    }

    throw new Error(`${filePath} has no COMM chunk`);
}

test("a recorded music bank encodes its tracks at the bank's sample rate", {skip: containerSkipReason}, async () => {
    const workDir = tempDirectory();
    const result = await AudioBankBuilder.buildRecordedMusicBank(writeTestTracks(), "recorded", workDir);

    assert.deepStrictEqual(result.tracks, ["0_low", "1_high"]);
    assert.deepStrictEqual(result.files, ["0_low.ogg", "1_high.ogg"]);
    assert.strictEqual(result.sampleRate, 22050);
    assert.strictEqual(bankSampleRate(fs.readFileSync(result.ctlPath)), 22050);

    const decayTimes = soundDecayTimes(fs.readFileSync(result.ctlPath));
    assert.strictEqual(decayTimes.length, 2);

    result.tracks.forEach((track, i) => {
        // stereo tracks are downmixed to mono
        assert.deepStrictEqual(aiffFormat(path.join(workDir, `${track}.aiff`)), {channels: 1, sampleRate: 22050}, track);

        // the decay time is measured at the output rate, the sound player divides it by the pitch
        const sampleCount = AudioBankBuilder.soundSampleCount(Aifc.load(path.join(workDir, `${track}.aifc`)));
        assert.strictEqual(decayTimes[i], Math.ceil(sampleCount * 1000000 / N64Defs.AudioOutputRate), track);
        assert.strictEqual(result.durations[i], sampleCount / 22050, track);
    });

    // allow for the Vorbis encoder's padding and the last partial VADPCM frame
    assert.ok(Math.abs(result.durations[0] - 2) < 0.05, `0_low: ${result.durations[0]} s`);
    assert.ok(Math.abs(result.durations[1] - 1) < 0.05, `1_high: ${result.durations[1]} s`);
});

test("the N64 music bank processor writes a recorded music bank", {skip: containerSkipReason}, async () => {
    const assetDirectory = tempDirectory();
    const sourceDir = "music/recorded";
    writeTestTracks(path.join(assetDirectory, sourceDir));
    const outputDirectory = tempDirectory();
    const includeDirectory = tempDirectory();
    const assets = [];
    const musicBanks = [];
    const assetBundle = {
        withoutDefiningAssets: func => func(),
        addFile: (filePath, name) => assets.push({filePath, name}) - 1,
        addMusicBank: async (filePath, name) => musicBanks.push({filePath, name})
    };

    const processor = new MusicBankProcessor({assetDirectory, outputDirectory, includeDirectory, assetBundle});
    await captureConsole(() => processor.process({name: "recorded", dir: sourceDir, sampleRate: 16000}));

    assert.deepStrictEqual(assets.map(asset => asset.name), ["recorded"]);
    const musicBank = fs.readFileSync(path.join(outputDirectory, "recorded.musicbank"));
    assert.ok(musicBank.equals(MusicBankProcessor.musicBankHeader(2, 0, 0, MusicBankType.Recorded)), "the .musicbank is only the header");
    assert.deepStrictEqual(musicBanks, [{filePath: path.join(outputDirectory, "recorded.musicbank"), name: "recorded"}]);

    // the .instrumentbank is a sound bank header followed by the .ctl and .tbl
    const instrumentBank = fs.readFileSync(path.join(outputDirectory, "recorded.instrumentbank"));
    const ctl = instrumentBank.subarray(8, 8 + instrumentBank.readUInt32BE(4));
    assert.strictEqual(ctl.readUInt16BE(0), 0x4231);
    assert.strictEqual(bankSampleRate(ctl), 16000);

    assert.strictEqual(fs.readFileSync(path.join(includeDirectory, "music_bank_recorded.h"), "utf8"),
        "#pragma once\n\n#define music_bank_recorded_0_low 0\n#define music_bank_recorded_1_high 1\n");
    assert.match(fs.readFileSync(path.join(outputDirectory, "recorded.report.txt"), "utf8"), /^Recorded tracks: 16000 Hz mono, \.tbl /m);
});
