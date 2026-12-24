const AudioBankBuilder = require("./AudioBankBuilder");
const AudioHeader = require("../AudioHeader");
const SoundBank = require("./SoundBank");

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
            const result = await AudioBankBuilder.buildMusicBank(sourceDir, name, tempDir.name, AudioBankBuilder.generalMidiDirectory());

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
            console.log(`Successfully created: ${name}`);
        }
        finally {
            tempDir.removeCallback();
        }
    }
};

module.exports = N64LibUltraMusicBankProcessor;
