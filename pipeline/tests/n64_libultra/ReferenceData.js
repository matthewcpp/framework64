// Helpers for locating the reference outputs produced by generate_reference.sh

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const referenceDir = path.join(__dirname, "reference");
const assetDir = path.join(__dirname, "..", "..", "..", "assets");

// Source directories of the reference banks, relative to the asset directory.  Must match generate_reference.sh
const bankSources = {
    sound: {
        soundbank1: "sound_effects/bank1",
        soundbank2: "sound_effects/bank2",
        bomb_omb_sounds: "examples/collision_test/bomb_omb_battlefield/sounds"
    },
    music: {
        musicbank1: "music/bank1",
        musicbank2: "music/bank2",
        bomb_omb_music: "examples/collision_test/bomb_omb_battlefield/music"
    }
};

function sha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

/** Returns the path of a reference file which may be committed or stored in _local, or null if it is not available */
function referenceFile(relativePath) {
    for (const candidate of [path.join(referenceDir, relativePath), path.join(referenceDir, "_local", relativePath)]) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }

    return null;
}

/** Reference files larger than the commit limit are stored as a .sha256 file */
function referenceSha256(relativePath) {
    const filePath = path.join(referenceDir, relativePath);
    return fs.existsSync(filePath) ? sha256(fs.readFileSync(filePath)) : fs.readFileSync(filePath + ".sha256", "utf8").trim();
}

/** Returns the names of the items in a reference bank, in the order they were processed */
function bankContents(kind, bank) {
    return JSON.parse(fs.readFileSync(path.join(referenceDir, kind, bank, `${bank}.json`), "utf8"));
}

module.exports = {
    referenceDir: referenceDir,
    assetDir: assetDir,
    bankSources: bankSources,
    sha256: sha256,
    referenceFile: referenceFile,
    referenceSha256: referenceSha256,
    bankContents: bankContents
};
