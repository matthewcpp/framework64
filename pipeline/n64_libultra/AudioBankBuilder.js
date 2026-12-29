const Aifc = require("./Aifc");
const AudioTools = require("./AudioTools");
const BankCompiler = require("./BankCompiler");
const InsFile = require("./InsFile");
const Json2Ins = require("./Json2Ins");
const MidiType0 = require("./MidiType0");
const MusicBankType = require("../MusicBankType");
const N64Defs = require("./N64Defs");
const SequenceBank = require("./SequenceBank");
const Sf2Bank = require("./Sf2Bank");
const Sf2File = require("./Sf2File");
const Sf2Samples = require("./Sf2Samples");
const SoundBankData = require("./SoundBankData");
const Util = require("../Util");

const fs = require("fs");
const path = require("path");

const SupportedSoundFileTypes = new Set([".ogg", ".wav", ".aiff", ".flac"]);

function validateOutputRate(outputRate, description) {
    if (!Number.isInteger(outputRate) || outputRate <= 0) {
        throw new Error(`${description}: outputRate must be a positive integer, found: ${outputRate}`);
    }
}

/** Checks the rate a sound bank's sounds are encoded at, which cannot be higher than the output rate */
function validateSampleRate(sampleRate, outputRate, description) {
    if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > outputRate) {
        throw new Error(`${description}: sampleRate must be an integer from 1 to the audio output rate (${outputRate}), found: ${JSON.stringify(sampleRate)}`);
    }
}

/** VADPCM stores 16 samples in each 9 byte frame */
const AdpcmFrameBytes = 9;
const AdpcmFrameSamples = 16;

/** Returns the number of samples the synthesizer plays from a VADPCM sound, it only plays whole frames */
function soundSampleCount(aifc) {
    return Math.floor(aifc.soundData.length / AdpcmFrameBytes) * AdpcmFrameSamples;
}

/**
 * Returns the length in microseconds of a VADPCM sound played at a pitch of 1.0, which consumes samples at the output
 * rate whatever rate the sound was encoded at.
 */
function soundDuration(aifc, outputRate) {
    return Math.ceil(soundSampleCount(aifc) * 1000000 / outputRate);
}

// Recorded music tracks are encoded at this rate unless the music bank sets sampleRate
const DefaultRecordedSampleRate = 22050;

// The sound player computes when a sound ends as decayTime / pitch microseconds, limited to INT_MAX (about 35.8
// minutes, _DivS32ByF32 in n_sndplayer.c), so a longer track would end early.  decayTime alone does not catch this, it
// is measured at the output rate.
const MaxRecordedTrackSeconds = 35 * 60;

/** Throws if a sound of sampleCount samples encoded at sampleRate plays for longer than maxSeconds */
function validateSoundLength(file, sampleCount, sampleRate, maxSeconds) {
    const seconds = sampleCount / sampleRate;

    if (seconds > maxSeconds) {
        throw new Error(`${file}: length of ${seconds.toFixed(1)} seconds is longer than the limit of ${maxSeconds} seconds`);
    }
}

/** Returns the files in sourceDirectory with one of the extensions in fileTypes (compared in lower case), in sorted order */
function soundFiles(sourceDirectory, fileTypes = SupportedSoundFileTypes) {
    return Util.sortedDirectoryListing(sourceDirectory).filter(file => fileTypes.has(path.extname(file).toLowerCase()));
}

/**
 * Builds a sound effect bank from all supported audio files in a directory.
 * Each file is converted to a mono AIFF at the synthesizer output rate, VADPCM compressed and compiled into a single
 * instrument bank.  The sound player plays sounds at a pitch of 1.0, which consumes samples at the output rate, so sounds
 * must be encoded at that rate to play at the correct speed.  Intermediate files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, sounds, files, sampleCounts} where sounds is the list of sound names, in sound number
 * order, files the source file names and sampleCounts the number of samples played from each sound.
 * options.outputRate sets the synthesizer output rate, defaults to N64Defs.AudioOutputRate.
 * options.sampleRate sets the rate the sounds are encoded at, defaults to the output rate.  It is stored as the bank's
 * sample rate, sounds encoded at a lower rate must be played at a pitch of sampleRate / outputRate.
 * options.fileTypes sets the file extensions included in the bank, defaults to SupportedSoundFileTypes.
 * options.maxSoundSeconds rejects sounds which play for longer than this at sampleRate.
 * options.convertToAiff(sourcePath, aiffPath, sampleRate) may be supplied to replace the default ffmpeg conversion.
 * options.legacyEnvelope set to true shares the fading envelope of framework64-audio-container between all sounds,
 * see SoundBankData.  Only used to reproduce the legacy output.
 */
async function buildSoundBank(sourceDirectory, name, workDirectory, options = {}) {
    const outputRate = options.outputRate ?? N64Defs.AudioOutputRate;
    const convertToAiff = options.convertToAiff ?? AudioTools.convertToAiff;
    validateOutputRate(outputRate, `Sound bank ${name}`);
    const sampleRate = options.sampleRate ?? outputRate;
    validateSampleRate(sampleRate, outputRate, `Sound bank ${name}`);

    const soundBankData = new SoundBankData(sampleRate, {legacyEnvelope: options.legacyEnvelope ?? false});
    const sounds = [];
    const files = [];
    const sampleCounts = [];

    for (const file of soundFiles(sourceDirectory, options.fileTypes)) {
        const soundName = path.basename(file, path.extname(file));
        const aiffPath = path.join(workDirectory, `${soundName}.aiff`);
        const tablePath = path.join(workDirectory, `${soundName}.table`);
        const aifcPath = path.join(workDirectory, `${soundName}.aifc`);

        await convertToAiff(path.join(sourceDirectory, file), aiffPath, sampleRate);
        await AudioTools.tableDesign(aiffPath, tablePath);
        await AudioTools.vadpcmEncode(tablePath, aiffPath, aifcPath);

        const aifc = Aifc.load(aifcPath);
        const sampleCount = soundSampleCount(aifc);

        if (options.maxSoundSeconds !== undefined) {
            validateSoundLength(`Sound bank ${name}: ${file}`, sampleCount, sampleRate, options.maxSoundSeconds);
        }

        // the duration is measured at the output rate, the sound player divides it by the pitch
        soundBankData.addSound(path.basename(aifcPath), soundDuration(aifc, outputRate));
        sounds.push(soundName);
        files.push(file);
        sampleCounts.push(sampleCount);
    }

    if (sounds.length === 0) {
        throw new Error(`Sound bank ${name}: no supported audio files found in ${sourceDirectory}`);
    }

    const insPath = path.join(workDirectory, `${name}.ins`);
    new Json2Ins(soundBankData.data).writeIns(insPath);

    const outputPrefix = path.join(workDirectory, name);
    BankCompiler.compileToFiles(insPath, outputPrefix, workDirectory);

    return {ctlPath: `${outputPrefix}.ctl`, tblPath: `${outputPrefix}.tbl`, sounds: sounds, files: files, sampleCounts: sampleCounts};
}

/**
 * Builds the instrument bank of a recorded music bank from the .ogg tracks in a directory: a sound bank with one sound
 * per track, in sorted file order.  The tracks are encoded at options.sampleRate (default DefaultRecordedSampleRate),
 * which is stored as the bank's sample rate, and the runtime plays them at a pitch of sampleRate / outputRate.
 * Tracks longer than MaxRecordedTrackSeconds are rejected.  Intermediate files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, tracks, files, durations, sampleRate} where tracks is the list of track names, in track
 * number order, files the source file names and durations the length of each track in seconds.
 * options.outputRate and options.convertToAiff are those of buildSoundBank.
 */
async function buildRecordedMusicBank(sourceDirectory, name, workDirectory, options = {}) {
    const sampleRate = options.sampleRate ?? DefaultRecordedSampleRate;
    const result = await buildSoundBank(sourceDirectory, name, workDirectory, {
        outputRate: options.outputRate,
        convertToAiff: options.convertToAiff,
        sampleRate: sampleRate,
        fileTypes: MusicBankType.RecordedFileTypes,
        maxSoundSeconds: MaxRecordedTrackSeconds
    });

    return {
        ctlPath: result.ctlPath,
        tblPath: result.tblPath,
        tracks: result.sounds,
        files: result.files,
        durations: result.sampleCounts.map(sampleCount => sampleCount / sampleRate),
        sampleRate: sampleRate
    };
}

/**
 * Builds a sequence bank from all MIDI files in a directory, along with an instrument bank containing only the
 * General MIDI instruments needed to play them.  The instruments come from the N64 General MIDI bank in
 * generalMidiDirectory, or from a SoundFont when options.soundFont is set (see buildInstrumentBank).  Intermediate
 * files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, sbkPath, songs, report, warnings, samples} where songs is the list of song names, in
 * sequence number order, report is the size report (see bankSizeReport), warnings lists the warnings about the bank's
 * instruments and songs, and samples is {encoded, cached} for SoundFont banks.  The report and warnings are returned
 * rather than printed, so that the caller can write them to a file.
 * options.keepPercussionProgramChanges keeps program changes on MIDI channel 10, see MidiType0.
 * options.includeAllSelectedInstruments set to false only includes instruments which play notes, see Json2Ins.
 * options.outputRate sets the synthesizer output rate the keymaps are tuned for, defaults to N64Defs.AudioOutputRate.
 */
async function buildMusicBank(sourceDirectory, name, workDirectory, generalMidiDirectory, options = {}) {
    const midiOptions = {
        keepPercussionProgramChanges: options.keepPercussionProgramChanges ?? false,
        includeAllSelectedInstruments: options.includeAllSelectedInstruments ?? true,
        outputRate: options.outputRate ?? N64Defs.AudioOutputRate
    };
    validateOutputRate(midiOptions.outputRate, `Music bank ${name}`);
    const songs = [];
    const type0Paths = [];
    const compressedPaths = [];

    // the same MIDI files as the desktop pipeline, so that track numbers match
    for (const file of Util.sortedDirectoryListing(sourceDirectory)) {
        if (!MusicBankType.MidiFileTypes.has(MusicBankType.fileExtension(file))) {
            continue;
        }

        const songName = path.basename(file, path.extname(file));
        const type0Path = path.join(workDirectory, file);
        const compressedPath = path.join(workDirectory, `${songName}.cmp`);

        MidiType0.convertFile(path.join(sourceDirectory, file), type0Path, midiOptions);
        await AudioTools.midiCompress(type0Path, compressedPath);

        songs.push(songName);
        type0Paths.push(type0Path);
        compressedPaths.push(compressedPath);
    }

    if (songs.length === 0) {
        throw new Error(`Music bank ${name}: no MIDI files (.mid, .midi) found in ${sourceDirectory}`);
    }

    const sbkPath = path.join(workDirectory, `${name}.sbk`);
    // the runtime reads each sequence into a fixed size buffer
    SequenceBank.writeFile(sbkPath, compressedPaths, {maxSequenceSize: N64Defs.SequenceBufferSize});

    const instrumentBank = await buildInstrumentBank(type0Paths, name, workDirectory, generalMidiDirectory, options);
    return {...instrumentBank, sbkPath: sbkPath, songs: songs};
}

/**
 * Builds the instrument bank for a music bank, containing only the instruments needed to play the type 0 MIDI files.
 * The instruments come from the N64 General MIDI bank in generalMidiDirectory, unless options.soundFont is set to
 * {path, cacheDirectory, maxSampleRate, maxReleaseTime, encode}: then the General MIDI presets of the SoundFont at path
 * are converted (see Sf2Bank), and the samples they need are encoded, or read from the sample cache in cacheDirectory
 * (see Sf2Samples).  maxSampleRate defaults to the output rate, maxReleaseTime (seconds) to
 * Sf2Bank.DefaultMaxReleaseTime, and encode replaces the sample encoder for testing.
 * Other options are those of buildMusicBank.
 *
 * Returns {ctlPath, tblPath, report, warnings, samples}, see buildMusicBank.
 */
async function buildInstrumentBank(type0Paths, name, workDirectory, generalMidiDirectory, options = {}) {
    const midiOptions = {
        keepPercussionProgramChanges: options.keepPercussionProgramChanges ?? false,
        includeAllSelectedInstruments: options.includeAllSelectedInstruments ?? true,
        outputRate: options.outputRate ?? N64Defs.AudioOutputRate
    };
    const soundFont = options.soundFont ?? null;
    let json2ins;
    let soundFontBank = null;
    let sf2 = null;

    if (soundFont !== null) {
        sf2 = Sf2File.load(soundFont.path);
        soundFontBank = Sf2Bank.convert(sf2, {
            outputRate: midiOptions.outputRate,
            maxSampleRate: soundFont.maxSampleRate ?? midiOptions.outputRate,
            maxReleaseTime: soundFont.maxReleaseTime ?? Sf2Bank.DefaultMaxReleaseTime
        });
        json2ins = new Json2Ins(soundFontBank.bank, midiOptions);
    }
    else {
        // filter the General MIDI bank to only the instruments needed to play the songs
        json2ins = Json2Ins.load(path.join(generalMidiDirectory, "n64_gm.json"), midiOptions);
    }

    for (const type0Path of type0Paths) {
        json2ins.filterMidiFile(type0Path);
    }

    const insPath = path.join(workDirectory, `${name}.ins`);
    json2ins.writeIns(insPath);
    const ins = InsFile.load(insPath);
    const warnings = [];
    let samples = null;
    let sampleDirectory = generalMidiDirectory;

    if (soundFontBank !== null) {
        // only the warnings of the instruments in this bank are reported, along with those for the whole SoundFont
        const instrumentNames = new Set(ins.objects.filter(object => object.type === "instrument").map(object => object.name));
        const instrumentWarnings = new Set([...soundFontBank.warningsByInstrument.values()].flat());
        warnings.push(
            ...soundFontBank.warnings.filter(warning => !instrumentWarnings.has(warning)),
            ...[...soundFontBank.warningsByInstrument].filter(([instrument]) => instrumentNames.has(instrument)).flatMap(([, list]) => list)
        );

        samples = await Sf2Samples.extract(sf2, soundFontBank.samples, sampleNames(ins), workDirectory, {
            cacheDirectory: soundFont.cacheDirectory,
            soundFontKey: Sf2Samples.soundFontKey(soundFont.path),
            encode: soundFont.encode
        });
        sampleDirectory = workDirectory;
    }

    warnings.push(...json2ins.warnings);

    const outputPrefix = path.join(workDirectory, name);
    BankCompiler.compileToFiles(insPath, outputPrefix, sampleDirectory);

    const ctlPath = `${outputPrefix}.ctl`;
    const tblPath = `${outputPrefix}.tbl`;
    const report = bankSizeReport(`Music bank ${name}`, insPath, ctlPath, tblPath, sampleDirectory, samples);

    if (fs.statSync(ctlPath).size > LargeCtlSize) {
        warnings.push(`the .ctl is larger than ${formatSize(LargeCtlSize)}, it is loaded into RAM`);
    }

    return {ctlPath: ctlPath, tblPath: tblPath, report: report, warnings: warnings, samples: samples};
}

/** Returns the sample files used by the sounds of an .ins file, in definition order */
function sampleNames(ins) {
    return [...new Set(ins.objects.filter(object => object.type === "sound")
        .flatMap(object => object.statements.filter(statement => statement.key === "use").map(statement => statement.value)))];
}

// .ctl data is held in RAM, warn when a bank's is larger than this
const LargeCtlSize = 64 * 1024;

function formatSize(bytes) {
    return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Returns the lines of a size report for a compiled bank: the .ctl size (held in RAM) and the .tbl size (read from ROM),
 * the number of instruments, sounds and samples, then the sample data used by each instrument, largest first.  A
 * sample shared by several instruments is counted for each of them.  samples is {encoded, cached} for SoundFont banks,
 * or null.  description begins each line.
 */
function bankSizeReport(description, insPath, ctlPath, tblPath, sampleDirectory, samples = null) {
    const ins = InsFile.load(insPath);
    const sounds = new Map(ins.objects.filter(object => object.type === "sound")
        .map(object => [object.name, object.statements.find(statement => statement.key === "use").value]));
    const instruments = ins.objects.filter(object => object.type === "instrument");
    const sampleSizes = new Map();

    const sampleSize = file => {
        if (!sampleSizes.has(file)) {
            sampleSizes.set(file, Aifc.load(path.join(sampleDirectory, file)).soundData.length);
        }
        return sampleSizes.get(file);
    };

    const instrumentSizes = instruments.map(instrument => {
        const files = new Set(instrument.statements.filter(statement => statement.key === "sound").map(statement => sounds.get(statement.value)));
        return {name: instrument.name, bytes: [...files].reduce((sum, file) => sum + sampleSize(file), 0)};
    }).sort((a, b) => (b.bytes - a.bytes) || a.name.localeCompare(b.name));

    const ctlSize = fs.statSync(ctlPath).size;
    const sampleCount = new Set(sounds.values()).size;
    const cacheSummary = samples === null ? "" : ` (${samples.encoded} encoded, ${samples.cached} cached)`;
    const lines = [
        `${description}: .ctl ${formatSize(ctlSize)} (RAM), .tbl ${formatSize(fs.statSync(tblPath).size)} (ROM); ` +
        `${instruments.length} instruments, ${sounds.size} sounds, ${sampleCount} samples${cacheSummary}`
    ];

    for (const instrument of instrumentSizes) {
        lines.push(`    ${instrument.name}: ${formatSize(instrument.bytes)}`);
    }

    return lines;
}

/** Returns the General MIDI bank directory provided by the n64_libultra container */
function generalMidiDirectory() {
    const directory = process.env.FW64_N64_GM_DIR;

    if (!directory || !fs.existsSync(path.join(directory, "n64_gm.json"))) {
        throw new Error("The N64 General MIDI bank was not found.  FW64_N64_GM_DIR should be set by the n64_libultra container.");
    }

    return directory;
}

module.exports = {
    buildSoundBank: buildSoundBank,
    buildRecordedMusicBank: buildRecordedMusicBank,
    soundFiles: soundFiles,
    soundDuration: soundDuration,
    soundSampleCount: soundSampleCount,
    validateSampleRate: validateSampleRate,
    validateSoundLength: validateSoundLength,
    DefaultRecordedSampleRate: DefaultRecordedSampleRate,
    MaxRecordedTrackSeconds: MaxRecordedTrackSeconds,
    buildMusicBank: buildMusicBank,
    buildInstrumentBank: buildInstrumentBank,
    bankSizeReport: bankSizeReport,
    formatSize: formatSize,
    generalMidiDirectory: generalMidiDirectory
};
