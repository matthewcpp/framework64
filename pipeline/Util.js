const fs = require("fs");
const path = require("path");

//https://graphics.stanford.edu/~seander/bithacks.html#RoundUpPowerOf2
function nextPowerOf2(v) {
    v--;
    v |= v >> 1;
    v |= v >> 2;
    v |= v >> 4;
    v |= v >> 8;
    v |= v >> 16;

    return ++v;
}

function isPowerOf2(x) {
    return (x & (x - 1)) === 0;
}

function safeDefineName(name) {
    return name.replaceAll(' ', '_').replaceAll('-', '_').replaceAll('.', '_');
}

function mat4IdentityBuffer() {
    const b = Buffer.alloc(16 * 4, 0);
    b.writeFloatLE(1.0, 0);
    b.writeFloatLE(1.0, 5 * 4);
    b.writeFloatLE(1.0, 10 * 4);
    b.writeFloatLE(1.0, 15 * 4);
    return b;
}

/** Returns the asset include directory given the base asset output directory. */
function assetIncludeDirectory(outputDirectory) {
    return path.join(outputDirectory, "include", "assets");
}

/**
 * Returns the names of the entries in a directory, sorted so that the order is the same on every platform and
 * filesystem.  Names are compared by character code (not locale), e.g. "misc_menu.ogg" sorts before "misc_menu_2.ogg".
 */
function sortedDirectoryListing(directory) {
    return fs.readdirSync(directory).sort();
}

module.exports = {
    nextPowerOf2: nextPowerOf2,
    isPowerOf2: isPowerOf2,
    safeDefineName: safeDefineName,
    mat4IdentityBuffer: mat4IdentityBuffer,
    assetIncludeDirectory: assetIncludeDirectory,
    sortedDirectoryListing: sortedDirectoryListing
}
