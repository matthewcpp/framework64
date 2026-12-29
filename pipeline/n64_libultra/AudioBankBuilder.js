const Aifc = require("./Aifc");
const AudioTools = require("./AudioTools");
const BankCompiler = require("./BankCompiler");
const InsFile = require("./InsFile");
const Json2Ins = require("./Json2Ins");
const MidiType0 = require("./MidiType0");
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

/** VADPCM stores 16 samples in each 9 byte frame */
const AdpcmFrameBytes = 9;
const AdpcmFrameSamples = 16;

/**
 * Returns the length in microseconds of a VADPCM sound played at a pitch of 1.0, which consumes samples at the output
 * rate whatever rate the sound was encoded at.  The synthesizer only plays whole frames.
 */
function soundDuration(aifc, outputRate) {
    const sampleCount = Math.floor(aifc.soundData.length / AdpcmFrameBytes) * AdpcmFrameSamples;
    return Math.ceil(sampleCount * 1000000 / outputRate);
}

/**
 * Builds a sound effect bank from all supported audio files in a directory.
 * Each file is converted to a mono AIFF at the synthesizer output rate, VADPCM compressed and compiled into a single
 * instrument bank.  The sound player plays sounds at a pitch of 1.0, which consumes samples at the output rate, so sounds
 * must be encoded at that rate to play at the correct speed.  Intermediate files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, sounds} where sounds is the list of sound names, in sound number order.
 * options.outputRate sets the synthesizer output rate, defaults to N64Defs.AudioOutputRate.
 * options.convertToAiff(sourcePath, aiffPath, sampleRate) may be supplied to replace the default ffmpeg conversion.
 * options.legacyEnvelope set to true shares the fading envelope of framework64-audio-container between all sounds,
 * see SoundBankData.  Only used to reproduce the legacy output.
 */
async function buildSoundBank(sourceDirectory, name, workDirectory, options = {}) {
    const outputRate = options.outputRate ?? N64Defs.AudioOutputRate;
    const convertToAiff = options.convertToAiff ?? AudioTools.convertToAiff;
    validateOutputRate(outputRate, `Sound bank ${name}`);

    const soundBankData = new SoundBankData(outputRate, {legacyEnvelope: options.legacyEnvelope ?? false});
    const sounds = [];

    for (const file of Util.sortedDirectoryListing(sourceDirectory)) {
        const extension = path.extname(file).toLowerCase();

        if (!SupportedSoundFileTypes.has(extension)) {
            continue;
        }

        const soundName = path.basename(file, path.extname(file));
        const aiffPath = path.join(workDirectory, `${soundName}.aiff`);
        const tablePath = path.join(workDirectory, `${soundName}.table`);
        const aifcPath = path.join(workDirectory, `${soundName}.aifc`);

        await convertToAiff(path.join(sourceDirectory, file), aiffPath, outputRate);
        await AudioTools.tableDesign(aiffPath, tablePath);
        await AudioTools.vadpcmEncode(tablePath, aiffPath, aifcPath);

        soundBankData.addSound(path.basename(aifcPath), soundDuration(Aifc.load(aifcPath), outputRate));
        sounds.push(soundName);
    }

    if (sounds.length === 0) {
        throw new Error(`Sound bank ${name}: no supported audio files found in ${sourceDirectory}`);
    }

    const insPath = path.join(workDirectory, `${name}.ins`);
    new Json2Ins(soundBankData.data).writeIns(insPath);

    const outputPrefix = path.join(workDirectory, name);
    BankCompiler.compileToFiles(insPath, outputPrefix, workDirectory);

    return {ctlPath: `${outputPrefix}.ctl`, tblPath: `${outputPrefix}.tbl`, sounds: sounds};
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

    // currently only files with the .mid extension are processed
    for (const file of Util.sortedDirectoryListing(sourceDirectory)) {
        if (path.extname(file) !== ".mid") {
            continue;
        }

        const songName = path.basename(file, ".mid");
        const type0Path = path.join(workDirectory, file);
        const compressedPath = path.join(workDirectory, `${songName}.cmp`);

        MidiType0.convertFile(path.join(sourceDirectory, file), type0Path, midiOptions);
        await AudioTools.midiCompress(type0Path, compressedPath);

        songs.push(songName);
        type0Paths.push(type0Path);
        compressedPaths.push(compressedPath);
    }

    if (songs.length === 0) {
        throw new Error(`Music bank ${name}: no .mid files found in ${sourceDirectory}`);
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
    soundDuration: soundDuration,
    buildMusicBank: buildMusicBank,
    buildInstrumentBank: buildInstrumentBank,
    bankSizeReport: bankSizeReport,
    formatSize: formatSize,
    generalMidiDirectory: generalMidiDirectory
};
