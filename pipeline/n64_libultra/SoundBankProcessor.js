const AudioBankBuilder = require("./AudioBankBuilder");
const AudioHeader = require("../AudioHeader");
const N64Defs = require("./N64Defs");
const SoundBank = require("./SoundBank");

const tmp = require("tmp");

const fs = require("fs");
const path = require("path");

class N64LibUltraSoundBankProcessor {
    _environment;

    constructor(environment) {
        this._environment = environment;
    }

    async process(soundBank) {
        const sourceDir = path.join(this._environment.assetDirectory, soundBank.dir);
        const name = soundBank.name;

        if (!fs.existsSync(sourceDir)) {
            throw new Error(`Source directory: ${sourceDir} does not exist`);
        }

        const tempDir = tmp.dirSync({unsafeCleanup: true});

        try {
            console.log(`Creating sound bank: ${name} from ${sourceDir}`);
            if (Object.hasOwn(soundBank, "sampleRate")) {
                console.warn(`Sound bank ${name} warning: sampleRate is no longer supported and is ignored, sounds are encoded at the audio output rate (${N64Defs.AudioOutputRate} Hz)`);
            }

            const result = await AudioBankBuilder.buildSoundBank(sourceDir, name, tempDir.name);

            const soundBankPath = path.join(this._environment.outputDirectory, name + ".soundbank");
            SoundBank.writeFile(soundBankPath, result.ctlPath, result.tblPath, result.sounds.length);
            this._environment.assetBundle.addSoundBank(soundBankPath, name);
            AudioHeader.writeSoundBankHeader(result.sounds, name, this._environment.includeDirectory);
            console.log(`Successfully created: ${name}`);
        }
        finally {
            tempDir.removeCallback();
        }
    }
};

module.exports = N64LibUltraSoundBankProcessor
