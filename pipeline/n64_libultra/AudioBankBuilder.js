const AudioTools = require("./AudioTools");
const BankCompiler = require("./BankCompiler");
const Json2Ins = require("./Json2Ins");
const MidiType0 = require("./MidiType0");
const N64Defs = require("./N64Defs");
const SequenceBank = require("./SequenceBank");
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

/**
 * Builds a sound effect bank from all supported audio files in a directory.
 * Each file is converted to a mono AIFF at the synthesizer output rate, VADPCM compressed and compiled into a single
 * instrument bank.  The sound player plays sounds at a pitch of 1.0, which consumes samples at the output rate, so sounds
 * must be encoded at that rate to play at the correct speed.  Intermediate files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, sounds} where sounds is the list of sound names, in sound number order.
 * options.outputRate sets the synthesizer output rate, defaults to N64Defs.AudioOutputRate.
 * options.convertToAiff(sourcePath, aiffPath, sampleRate) may be supplied to replace the default ffmpeg conversion.
 */
async function buildSoundBank(sourceDirectory, name, workDirectory, options = {}) {
    const outputRate = options.outputRate ?? N64Defs.AudioOutputRate;
    const convertToAiff = options.convertToAiff ?? AudioTools.convertToAiff;
    validateOutputRate(outputRate, `Sound bank ${name}`);

    const soundBankData = new SoundBankData(outputRate);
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

        soundBankData.addSound(path.basename(aifcPath));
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
 * General MIDI instruments needed to play them.  Intermediate files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, sbkPath, songs} where songs is the list of song names, in sequence number order.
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

    // filter the General MIDI bank to only the instruments needed to play the songs
    const json2ins = Json2Ins.load(path.join(generalMidiDirectory, "n64_gm.json"), midiOptions);
    for (const type0Path of type0Paths) {
        json2ins.filterMidiFile(type0Path);
    }

    for (const warning of json2ins.warnings) {
        console.warn(`Music bank ${name} warning: ${warning}`);
    }

    const insPath = path.join(workDirectory, `${name}.ins`);
    json2ins.writeIns(insPath);

    const outputPrefix = path.join(workDirectory, name);
    BankCompiler.compileToFiles(insPath, outputPrefix, generalMidiDirectory);

    return {ctlPath: `${outputPrefix}.ctl`, tblPath: `${outputPrefix}.tbl`, sbkPath: sbkPath, songs: songs};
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
    buildMusicBank: buildMusicBank,
    generalMidiDirectory: generalMidiDirectory
};
