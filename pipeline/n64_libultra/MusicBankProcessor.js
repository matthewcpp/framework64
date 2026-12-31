const AudioBankBuilder = require("./AudioBankBuilder");
const AudioHeader = require("../AudioHeader");
const MusicBankType = require("../MusicBankType");
const N64Defs = require("./N64Defs");
const SoundBank = require("./SoundBank");
const SoundFontSource = require("../common/SoundFontSource");

const tmp = require("tmp");

const fs = require("fs");
const path = require("path");

/** Value of the type field of the .musicbank header, read by fw64_audio_load_musicbank_asset */
const MusicBankHeaderType = {
    [MusicBankType.Midi]: 0,
    [MusicBankType.Recorded]: 1
};

const MusicBankHeaderSize = 16;

class N64LibUltraMusicBankProcessor {
    _environment;

    constructor(environment) {
        this._environment = environment;
    }

    async process(musicBank) {
        const sourceDir = path.join(this._environment.assetDirectory, musicBank.dir);
        const name = musicBank.name;

        if (!fs.existsSync(sourceDir)) {
            throw new Error(`Source directory: ${sourceDir} does not exist`);
        }

        const type = MusicBankType.detect(sourceDir, name);
        const tempDir = tmp.dirSync({unsafeCleanup: true});

        try {
            if (type === MusicBankType.Recorded) {
                await this._processRecorded(musicBank, sourceDir, tempDir.name);
            }
            else {
                await this._processMidi(musicBank, sourceDir, tempDir.name);
            }

            console.log(`Successfully created: ${name}`);
        }
        finally {
            tempDir.removeCallback();
        }
    }

    async _processMidi(musicBank, sourceDir, workDir) {
        if (!Object.hasOwn(musicBank, "soundFont")) {
            throw new Error("MIDI based music banks must specify a sound font.")
        }

        const name = musicBank.name;
        console.log(`Creating sequence bank: ${name} from ${sourceDir}`);
        const options = await this._instrumentOptions(musicBank);
        // the General MIDI bank is only needed, and only required to be present, when no SoundFont is used
        const generalMidiDirectory = options.soundFont;
        const result = await AudioBankBuilder.buildMusicBank(sourceDir, name, workDir, generalMidiDirectory, options);

        const index = this._addInstrumentBank(name, result);
        const header = N64LibUltraMusicBankProcessor.musicBankHeader(result.songs.length, index, fs.statSync(result.sbkPath).size, MusicBankType.Midi);
        const musicBankPath = this._writeMusicBank(name, header, fs.readFileSync(result.sbkPath));

        AudioHeader.writeMusicBankHeader(N64LibUltraMusicBankProcessor.trackFiles(MusicBankType.Midi, result), name, this._environment.includeDirectory);
        await this._environment.assetBundle.addMusicBank(musicBankPath, name);

        this._writeReport(name, N64LibUltraMusicBankProcessor.reportText(musicBank, result), result.tblPath, result.warnings.length);
    }

    async _processRecorded(musicBank, sourceDir, workDir) {
        const name = musicBank.name;
        console.log(`Creating recorded music bank: ${name} from ${sourceDir}`);
        const result = await AudioBankBuilder.buildRecordedMusicBank(sourceDir, name, workDir, this._recordedOptions(musicBank));

        // a recorded bank has no sequence bank, its tracks are the sounds of the instrument bank
        const index = this._addInstrumentBank(name, result);
        const header = N64LibUltraMusicBankProcessor.musicBankHeader(result.tracks.length, index, 0, MusicBankType.Recorded);
        const musicBankPath = this._writeMusicBank(name, header, null);

        AudioHeader.writeMusicBankHeader(N64LibUltraMusicBankProcessor.trackFiles(MusicBankType.Recorded, result), name, this._environment.includeDirectory);
        await this._environment.assetBundle.addMusicBank(musicBankPath, name);

        this._writeReport(name, N64LibUltraMusicBankProcessor.recordedReportText(musicBank, result, fs.statSync(result.tblPath).size), result.tblPath, 0);
    }

    /** Writes the bank's .instrumentbank and adds it to the asset bundle, returns its asset index */
    _addInstrumentBank(name, result) {
        const instrumentBankPath = path.join(this._environment.outputDirectory, `${name}.instrumentbank`);
        SoundBank.writeFile(instrumentBankPath, result.ctlPath, result.tblPath, 0);
        let index = -1;
        this._environment.assetBundle.withoutDefiningAssets(() => {
            index = this._environment.assetBundle.addFile(instrumentBankPath, name);
        });

        return index;
    }

    /** Writes the .musicbank file: the header followed by the sequence bank, if there is one */
    _writeMusicBank(name, header, sequenceBank) {
        const musicBankPath = path.join(this._environment.outputDirectory, `${name}.musicbank`);
        const musicBankFile = fs.openSync(musicBankPath, "w");
        fs.writeSync(musicBankFile, header);

        if (sequenceBank) {
            fs.writeSync(musicBankFile, sequenceBank);
        }

        fs.closeSync(musicBankFile);
        return musicBankPath;
    }

    /** Writes the size report and warnings next to the bank, with a summary in the build output */
    _writeReport(name, text, tblPath, warningCount) {
        const reportPath = path.join(this._environment.outputDirectory, `${name}.report.txt`);
        fs.writeFileSync(reportPath, text);
        // const warnings = warningCount === 1 ? "1 warning" : `${warningCount} warnings`;
        // console.log(`Music bank ${name}: .tbl ${AudioBankBuilder.formatSize(fs.statSync(tblPath).size)}, ${warnings}, report: ${reportPath}`);
    }

    /**
     * Returns the header of a .musicbank file, read by the runtime as fw64MusicHeader: the track count, the asset index
     * of the instrument bank, the size of the sequence bank which follows (0 for a recorded bank) and the bank type.
     */
    static musicBankHeader(trackCount, instrumentBankIndex, sequenceBankSize, type) {
        if (!Object.hasOwn(MusicBankHeaderType, type)) {
            throw new Error(`Unknown music bank type: ${type}`);
        }

        const header = Buffer.alloc(MusicBankHeaderSize);
        header.writeUInt32BE(trackCount, 0);
        header.writeUInt32BE(instrumentBankIndex, 4);
        header.writeUInt32BE(sequenceBankSize, 8);
        header.writeUInt32BE(MusicBankHeaderType[type], 12);
        return header;
    }

    /**
     * Returns the file names given to AudioHeader for the bank's track defines.  AudioHeader removes the file extension,
     * so it is included to preserve track names containing a '.'.  Recorded banks use the source file names, as the
     * desktop pipeline does, so that both platforms define the same names.
     */
    static trackFiles(type, result) {
        return type === MusicBankType.Recorded ? result.files : result.songs.map(song => `${song}.mid`);
    }

    /** Returns the text of a music bank's report file: its instrument source, size report and warnings */
    static reportText(musicBank, result) {
        const lines = [
            `Music bank ${musicBank.name}`,
            `Instruments: ${musicBank.soundFont ? `SoundFont ${musicBank.soundFont}` : "N64 General MIDI bank"}`,
            "",
            ...result.report,
            "",
            result.warnings.length === 0 ? "Warnings: none" : `Warnings (${result.warnings.length}):`,
            ...result.warnings.map(warning => `    ${warning}`)
        ];

        return lines.join("\n") + "\n";
    }

    /** Returns the text of a recorded music bank's report file: the encode rate, .tbl size and the length of each track */
    static recordedReportText(musicBank, result, tblSize) {
        const lines = [
            `Music bank ${musicBank.name}`,
            `Recorded tracks: ${result.sampleRate} Hz mono, .tbl ${AudioBankBuilder.formatSize(tblSize)} (ROM)`,
            "",
            ...result.tracks.map((track, i) => `    ${i}: ${result.files[i]}: ${result.durations[i].toFixed(1)} s`)
        ];

        return lines.join("\n") + "\n";
    }

    /**
     * Returns the buildRecordedMusicBank options for a recorded music bank.  sampleRate (optional) is the rate the tracks
     * are encoded at, see AudioBankBuilder.DefaultRecordedSampleRate.  The SoundFont options do not apply and are
     * ignored with a warning.
     */
    _recordedOptions(musicBank) {
        for (const option of ["soundFont", "maxSampleRate", "maxReleaseTime"]) {
            if (Object.hasOwn(musicBank, option)) {
                console.warn(`Music bank ${musicBank.name} warning: ${option} does not apply to recorded music banks and is ignored`);
            }
        }

        const sampleRate = musicBank.sampleRate ?? AudioBankBuilder.DefaultRecordedSampleRate;
        AudioBankBuilder.validateSampleRate(sampleRate, N64Defs.AudioOutputRate, `Music bank ${musicBank.name}`);

        return {sampleRate: sampleRate};
    }

    /**
     * Returns the buildMusicBank options for a music bank's instruments.  soundFont (optional) is a URL or a path relative
     * to the asset directory.  Only with soundFont, maxSampleRate (optional) caps the rate SoundFont samples are encoded
     * at, and maxReleaseTime (optional, seconds) caps the release time of the sounds, see Sf2Bank.DefaultMaxReleaseTime.
     */
    async _instrumentOptions(musicBank) {
        const name = musicBank.name;

        if (Object.hasOwn(musicBank, "sampleRate")) {
            console.warn(`Music bank ${name} warning: sampleRate only applies to recorded music banks and is ignored`);
        }

        if (!Object.hasOwn(musicBank, "soundFont")) {
            for (const option of ["maxSampleRate", "maxReleaseTime"]) {
                if (Object.hasOwn(musicBank, option)) {
                    console.warn(`Music bank ${name} warning: ${option} only applies to SoundFont music banks and is ignored`);
                }
            }

            return {};
        }

        const maxSampleRate = musicBank.maxSampleRate ?? null;
        if (maxSampleRate !== null && !(Number.isInteger(maxSampleRate) && maxSampleRate > 0)) {
            throw new Error(`Music bank ${name}: maxSampleRate must be a positive integer, found: ${JSON.stringify(maxSampleRate)}`);
        }

        const maxReleaseTime = musicBank.maxReleaseTime ?? null;
        if (maxReleaseTime !== null && !(typeof maxReleaseTime === "number" && maxReleaseTime > 0)) {
            throw new Error(`Music bank ${name}: maxReleaseTime must be a positive number of seconds, found: ${JSON.stringify(maxReleaseTime)}`);
        }

        const soundFontPath = await SoundFontSource.resolve(musicBank.soundFont, this._environment.assetDirectory, this._environment.cacheDirectory);

        return {
            soundFont: {
                path: soundFontPath,
                cacheDirectory: this._environment.cacheDirectory,
                maxSampleRate: maxSampleRate,
                maxReleaseTime: maxReleaseTime
            }
        };
    }
};

module.exports = N64LibUltraMusicBankProcessor;
