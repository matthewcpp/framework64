const AudioTools = require("./AudioTools");
const BankCompiler = require("./BankCompiler");
const Json2Ins = require("./Json2Ins");
const MidiType0 = require("./MidiType0");
const SequenceBank = require("./SequenceBank");
const SoundBankData = require("./SoundBankData");
const Util = require("../Util");

const fs = require("fs");
const path = require("path");

const SupportedSoundFileTypes = new Set([".ogg", ".wav", ".aiff", ".flac"]);

/** Sample rate used for sound banks which do not specify one */
const DefaultSoundBankSampleRate = 22050;

/**
 * Builds a sound effect bank from all supported audio files in a directory.
 * Each file is converted to a mono AIFF at the bank's sample rate, VADPCM compressed and compiled into a single
 * instrument bank.  libultra plays every sound in a bank at the bank's sample rate, so all sounds are resampled to it.
 * Intermediate files are written to workDirectory.
 *
 * Returns {ctlPath, tblPath, sounds} where sounds is the list of sound names, in sound number order.
 * options.sampleRate sets the sample rate of the bank, defaults to DefaultSoundBankSampleRate.
 * options.convertToAiff(sourcePath, aiffPath, sampleRate) may be supplied to replace the default ffmpeg conversion.
 */
async function buildSoundBank(sourceDirectory, name, workDirectory, options = {}) {
    const sampleRate = options.sampleRate ?? DefaultSoundBankSampleRate;
    const convertToAiff = options.convertToAiff ?? AudioTools.convertToAiff;

    if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
        throw new Error(`Sound bank ${name}: sampleRate must be a positive integer, found: ${sampleRate}`);
    }

    const soundBankData = new SoundBankData(sampleRate);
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

        await convertToAiff(path.join(sourceDirectory, file), aiffPath, sampleRate);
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
 */
async function buildMusicBank(sourceDirectory, name, workDirectory, generalMidiDirectory, options = {}) {
    const midiOptions = {keepPercussionProgramChanges: options.keepPercussionProgramChanges ?? false};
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
    SequenceBank.writeFile(sbkPath, compressedPaths);

    // filter the General MIDI bank to only the instruments needed to play the songs
    const json2ins = Json2Ins.load(path.join(generalMidiDirectory, "n64_gm.json"), midiOptions);
    for (const type0Path of type0Paths) {
        json2ins.filterMidiFile(type0Path);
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
    DefaultSoundBankSampleRate: DefaultSoundBankSampleRate,
    buildSoundBank: buildSoundBank,
    buildMusicBank: buildMusicBank,
    generalMidiDirectory: generalMidiDirectory
};
