const AudioHeader = require("../AudioHeader");
const MusicBankType = require("../MusicBankType");
const SoundFontSource = require("../common/SoundFontSource");
const Util = require("../Util");

const RunInDocker = require("../RunInDocker");
const { spawn } = require("child_process");

const fs = require("fs");
const fse = require("fs-extra");
const path = require("path");
const util = require("util");

class DesktopMusicBankProcessor {
    _environment;

    static midiAlternateExtension = ".desktop_ogg";

    constructor(environment) {
        this._environment = environment;
    }

    async process(musicBank) {
        const musicBankName = (!!musicBank.name) ? musicBank.name : path.basename(musicBank.dir);
        const sourceDir = path.join(this._environment.assetDirectory, musicBank.dir);
        const destDirName = Util.safeDefineName(musicBankName);
        const destDir = path.join(this._environment.outputDirectory, destDirName);

        await this._processMusicBankInDocker(musicBank);

        // a bank mixing MIDI files and recorded tracks is rejected, as it is on N64, so track numbers match
        const bankType = MusicBankType.detect(sourceDir, musicBankName);

        let soundFontFileName = "";

        // bundle the required soundfont in the output directory
        if (bankType === MusicBankType.Midi) {
            if (!Object.hasOwn(musicBank, "soundFont")) {
                throw new Error("MIDI based music banks must specify a sound font.")
            }

            const soundFontSrcPath = await SoundFontSource.resolve(musicBank.soundFont, this._environment.assetDirectory, this._environment.cacheDirectory);
            soundFontFileName = path.basename(soundFontSrcPath);

            const soundFontDir = path.join(this._environment.outputDirectory, "soundfonts");
            fse.ensureDirSync(soundFontDir);

            const soundFontDest = path.join(soundFontDir, soundFontFileName);
            if (!fs.existsSync(soundFontDest)) {
                fs.copyFileSync(soundFontSrcPath, soundFontDest);
            }
        }

        fs.mkdirSync(destDir);

        const files = Util.sortedDirectoryListing(sourceDir);
        const musicBankFiles = [];
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const ext = MusicBankType.fileExtension(file);

            const destFile =  + ext;
            const sourceFilePath = path.join(sourceDir, file);
            let destFilePath = null;

            // Note: This needs to match fw64Audio::music_track_name in audio.cpp
            if (MusicBankType.MidiFileTypes.has(ext)) {
                destFilePath = path.join(destDir, musicBankFiles.length.toString() + ".midi");
            } else if (MusicBankType.RecordedFileTypes.has(ext)) {
                destFilePath = path.join(destDir, musicBankFiles.length.toString() + ".ogg");
            }
            else {
                console.log(`Musicbank ${musicBankName} Warning: skipping file with unsupported extension: ${file}.`);

                continue;
            }
            
            fs.copyFileSync(sourceFilePath, destFilePath);
            musicBankFiles.push(sourceFilePath);
        }

        const musicBankBuffer = Buffer.alloc(12);
        musicBankBuffer.writeUint32LE(musicBankFiles.length, 0);
        musicBankBuffer.writeUint32LE(musicBankFiles.length, bankType === MusicBankType.Midi ? 0 : 1, 4);
        musicBankBuffer.writeUint32LE(soundFontFileName.length, 8);

        // Note: This needs to match loading in fw64Audio::loadMusicBankAsset desktop/audio.cpp
        const musicBankFilePath = path.join(destDir, "bank.musicbank");
        const musicBankFile = fs.openSync(musicBankFilePath, "w");
        fs.writeSync(musicBankFile, musicBankBuffer);
        if (soundFontFileName.length > 0) {
            fs.writeSync(musicBankFile, soundFontFileName);
        }
        fs.closeSync(musicBankFile)

        this._environment.assetBundle.addMusicBank(destDirName, musicBankName);
        AudioHeader.writeMusicBankHeader(musicBankFiles, musicBankName, this._environment.includeDirectory);
    }

    async _processMusicBankInDocker(musicBank) {
        const containerName = `matthewcpp/framework64_desktop`;
        const processScrpt = "/opt/framework64/pipeline/desktop/ProcessMusicBank.js";
        const dockerArgs = RunInDocker.dockerRunArgsFromEnvironment(this._environment, containerName, processScrpt);
        dockerArgs.push(JSON.stringify(musicBank));

        await new Promise((resolve, reject) => {
            const docker = spawn("docker", dockerArgs, {stdio: "inherit"});

            docker.on("error", error => reject(new Error(`Unable to run docker, which is required to convert music banks: ${error.message}`)));
            docker.on("close", code => {
                if (code === 0) {
                    resolve();
                }
                else {
                    reject(new Error(`MusicBank processing failed in container (docker exited with status ${code})`));
                }
            });
        });
    }
};

module.exports = DesktopMusicBankProcessor;