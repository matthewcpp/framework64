const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

/** Subdirectory of the pipeline cache directory that downloaded SoundFonts are stored in */
const CacheSubdirectory = "soundfonts";

function isUrl(soundFont) {
    return /^https?:\/\//i.test(soundFont);
}

/**
 * Returns the path a SoundFont downloaded from url is cached at.  The file name starts with a hash of the URL so that
 * different URLs never collide.  The URL's file name is appended when it names an .sf2 file, which makes the cache
 * easier to inspect.  URLs such as Google Drive links have no useful file name, so only the hash is used for them.
 */
function cachePath(url, cacheDirectory) {
    const hash = crypto.createHash("sha256").update(url).digest("hex").substring(0, 16);
    const fileName = decodeURIComponent(path.posix.basename(new URL(url).pathname));
    const name = fileName.toLowerCase().endsWith(".sf2") ? `${hash}-${fileName.replace(/[^\w.\- ]/g, "_")}` : `${hash}.sf2`;

    return path.join(cacheDirectory, CacheSubdirectory, name);
}

/**
 * Throws if the file does not start with a RIFF sfbk header.  description identifies the SoundFont in the error.
 * A file that looks like an HTML page usually means a download link returned a web page instead of the file.
 */
function validateHeader(filePath, description) {
    const header = Buffer.alloc(12);
    const file = fs.openSync(filePath, "r");
    let bytesRead = 0;

    try {
        bytesRead = fs.readSync(file, header, 0, header.length, 0);
    }
    finally {
        fs.closeSync(file);
    }

    if (bytesRead === header.length && header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "sfbk") {
        return;
    }

    if (header.subarray(0, bytesRead).toString("latin1").trimStart().startsWith("<")) {
        throw new Error(`SoundFont ${description} is an HTML page, not an SF2 file.  The link may lead to a download page ` +
            "rather than the file itself.  For Google Drive, use a link of the form " +
            "https://drive.usercontent.google.com/download?id=<file id>&export=download&confirm=t");
    }

    throw new Error(`SoundFont ${description} is not an SF2 file (missing the RIFF sfbk header)`);
}

/**
 * Downloads url to destination.  The data is written to a temporary file which is renamed once the download completes
 * and is verified, so an interrupted or invalid download never leaves a file in the cache.
 */
async function download(url, destination, fetchFunc) {
    fs.mkdirSync(path.dirname(destination), {recursive: true});
    const tempPath = `${destination}.download-${process.pid}`;

    try {
        let response;
        try {
            response = await fetchFunc(url);
        }
        catch (error) {
            throw new Error(`Failed to download SoundFont ${url}: ${error.message}`);
        }

        if (!response.ok) {
            throw new Error(`Failed to download SoundFont ${url}: HTTP status ${response.status}`);
        }

        if (!response.body) {
            throw new Error(`Failed to download SoundFont ${url}: the response has no content`);
        }

        await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tempPath));
        validateHeader(tempPath, url);
        fs.renameSync(tempPath, destination);
    }
    finally {
        fs.rmSync(tempPath, {force: true});
    }
}

/**
 * Returns the local path of the SoundFont specified by a music bank's soundFont value.
 * A value starting with http:// or https:// is a URL.  It is downloaded into the cache directory, and a cached
 * download is reused without checking the URL again.  Delete the cached file to download it again.
 * Any other value is a path relative to the asset directory.
 * options.fetch replaces the global fetch function, for testing.
 */
async function resolve(soundFont, assetDirectory, cacheDirectory, options = {}) {
    if (typeof soundFont !== "string" || soundFont.length === 0) {
        throw new Error(`soundFont must be a path relative to the asset directory or a URL, found: ${JSON.stringify(soundFont)}`);
    }

    if (!isUrl(soundFont)) {
        const soundFontPath = path.join(assetDirectory, soundFont);

        if (!fs.existsSync(soundFontPath)) {
            throw new Error(`SoundFont ${soundFont} does not exist, expected it at: ${soundFontPath}`);
        }

        validateHeader(soundFontPath, soundFont);
        return soundFontPath;
    }

    const soundFontPath = cachePath(soundFont, cacheDirectory);

    if (fs.existsSync(soundFontPath)) {
        return soundFontPath;
    }

    console.log(`Downloading SoundFont ${soundFont} to ${soundFontPath}`);
    await download(soundFont, soundFontPath, options.fetch ?? fetch);

    return soundFontPath;
}

module.exports = {
    resolve: resolve,
    isUrl: isUrl,
    cachePath: cachePath,
    validateHeader: validateHeader
};
