const AudioBankBuilder = require("./AudioBankBuilder");
const AudioHeader = require("../AudioHeader");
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
            // the sample rate is optional and only used by the n64_libultra platform
            const result = await AudioBankBuilder.buildSoundBank(sourceDir, name, tempDir.name, {sampleRate: soundBank.sampleRate});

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
