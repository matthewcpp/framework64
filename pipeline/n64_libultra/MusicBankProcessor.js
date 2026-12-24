const AudioBankBuilder = require("./AudioBankBuilder");
const AudioHeader = require("../AudioHeader");
const SoundBank = require("./SoundBank");
const SoundFontSource = require("./SoundFontSource");

const tmp = require("tmp");

const fs = require("fs");
const path = require("path");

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

        const tempDir = tmp.dirSync({unsafeCleanup: true});

        try {
            console.log(`Creating sequence bank: ${name} from ${sourceDir}`);
            const options = await this._instrumentOptions(musicBank);
            // the General MIDI bank is only needed, and only required to be present, when no SoundFont is used
            const generalMidiDirectory = options.soundFont ? null : AudioBankBuilder.generalMidiDirectory();
            const result = await AudioBankBuilder.buildMusicBank(sourceDir, name, tempDir.name, generalMidiDirectory, options);

            const instrumentBankPath = path.join(this._environment.outputDirectory, `${name}.instrumentbank`);
            SoundBank.writeFile(instrumentBankPath, result.ctlPath, result.tblPath, 0);
            let index = -1;
            this._environment.assetBundle.withoutDefiningAssets(() => {
                index = this._environment.assetBundle.addFile(instrumentBankPath, name);
            });

            const sbkFileStats = fs.statSync(result.sbkPath);

            const musicBankHeader = Buffer.alloc(12);
            musicBankHeader.writeUInt32BE(result.songs.length, 0);
            musicBankHeader.writeUInt32BE(index, 4);
            musicBankHeader.writeUInt32BE(sbkFileStats.size, 8);

            const musicBankPath = path.join(this._environment.outputDirectory, `${name}.musicbank`);
            const musicBankFile = fs.openSync(musicBankPath, "w");
            fs.writeSync(musicBankFile, musicBankHeader);
            fs.writeSync(musicBankFile, fs.readFileSync(result.sbkPath));
            fs.closeSync(musicBankFile);

            // AudioHeader removes the file extension, include it so that song names containing a '.' are preserved
            AudioHeader.writeMusicBankHeader(result.songs.map(song => `${song}.mid`), name, this._environment.includeDirectory);

            await this._environment.assetBundle.addMusicBank(musicBankPath, name);

            // the size report and warnings are written next to the bank, with a summary in the build output
            const reportPath = path.join(this._environment.outputDirectory, `${name}.report.txt`);
            fs.writeFileSync(reportPath, N64LibUltraMusicBankProcessor.reportText(musicBank, result));
            const warningCount = result.warnings.length === 1 ? "1 warning" : `${result.warnings.length} warnings`;
            console.log(`Music bank ${name}: .tbl ${AudioBankBuilder.formatSize(fs.statSync(result.tblPath).size)}, ${warningCount}, report: ${reportPath}`);
            console.log(`Successfully created: ${name}`);
        }
        finally {
            tempDir.removeCallback();
        }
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

    /**
     * Returns the buildMusicBank options for a music bank's instruments.  soundFont (optional) is a URL or a path relative
     * to the asset directory.  Only with soundFont, maxSampleRate (optional) caps the rate SoundFont samples are encoded
     * at, and maxReleaseTime (optional, seconds) caps the release time of the sounds, see Sf2Bank.DefaultMaxReleaseTime.
     */
    async _instrumentOptions(musicBank) {
        const name = musicBank.name;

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
        console.log(`Music bank ${name}: using SoundFont ${musicBank.soundFont}`);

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
