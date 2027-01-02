const MusicBankType = require("../MusicBankType");
const SoundFontSource = require("../common/SoundFontSource");
const Util = require("../Util");

const fs = require("fs");
const path = require("path");
const { file } = require("tmp");

const containerAssetDir = "/asset_dir";
const containerOutputDir = "/output_dir";
const containerCacheDir = "/cache_dir";

async function main() {
    const musicBank = JSON.parse(process.argv[process.argv.length - 1]);

    const musicBankName = musicBank.name;
    const sourceDir = path.join(containerAssetDir, musicBank.dir);
    const destDirName = Util.safeDefineName(musicBankName);
    const destDir = path.join(containerOutputDir, destDirName);

    // a bank mixing MIDI files and recorded tracks is rejected, as it is on N64, so track numbers match
    const bankType = MusicBankType.detect(sourceDir, musicBankName);

    if (bankType === MusicBankType.Midi) {
        await _processMidiMusicBank(musicBank, sourceDir, destDir);
    } else {
        _processRecordedMusicBank(musicBank, sourceDir, destDir);
    }
}

async function _processMidiMusicBank(musicBank, sourceDir, destDir) {
    if (!Object.hasOwn(musicBank, "soundFont")) {
        throw new Error("MIDI based music banks must specify a sound font.")
    }

    const soundFontSrcPath = await SoundFontSource.resolve(musicBank.soundFont, containerAssetDir, containerCacheDir);
    console.log(`Process midi musicBank ${sourceDir} with ${soundFontSrcPath}`);

    const files = Util.sortedDirectoryListing(sourceDir);
        const musicBankFiles = [];
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const ext = MusicBankType.fileExtension(file);
    }
}

async function _renderMidiToOgg(sourcePath, destPath, soundFontPath) {
    const fluidsynthArgs = [
        '-n', '-l', '-i', '-q',
        '-r', String(sampleRate),
        '-T', 'oga',
        '-F', destPath,
        soundFontPath,
        sourcePath
    ]

    await new Promise((resolve, reject) => {
        const fluidsynth = spawn("fluidsynth", fluidsynthArgs, {stdio: "inherit"});

        fluidsynth.on("error", error => reject(new Error(`Unable to to convert ${file}: ${error.message}`)));
        fluidsynth.on("close", code => {
            if (code === 0) {
                resolve();
            }
            else {
                reject(new Error(`Rendering midi file: ${file} failed. fluidsynth exited with status ${code}`));
            }
        });
    });
}

function _processRecordedMusicBank(musicBank, sourceDir, destDir) {
    console.log(`Process recorded musicBank ${sourceDir}`);
}

main();
