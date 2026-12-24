const Aifc = require("./Aifc");
const AiffWriter = require("./AiffWriter");
const AudioTools = require("./AudioTools");
const Resampler = require("./Resampler");

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/** Subdirectory of the pipeline cache directory that encoded SoundFont samples are stored in */
const CacheSubdirectory = "soundfont_samples";

/**
 * Version of the encoded samples.  Increment it whenever the output of encode changes (the resampler, mixing, AIFF
 * writing or the encoder options), so that samples encoded by an earlier version are not reused.
 */
const CacheVersion = 1;

/**
 * Returns a key identifying a SoundFont file for the sample cache: a hash of its absolute path, size and modification
 * time.  Downloaded SoundFonts are stored at a fixed path in the cache directory, so this also identifies their URL.
 */
function soundFontKey(filePath) {
    const absolutePath = path.resolve(filePath);
    const stats = fs.statSync(absolutePath);
    return crypto.createHash("sha256").update(`${absolutePath}\n${stats.size}\n${stats.mtimeMs}`).digest("hex").substring(0, 16);
}

/**
 * Returns the sample points and loop of a sample entry from Sf2Bank.convert, ready to be written as an AIFF file:
 * linked stereo samples are mixed, and the points are resampled to the entry's encode rate.  A looped sample stops one
 * VADPCM frame after its loop end (see Resampler).  The loop is relative to the returned points.
 */
function preparePoints(sf2, entry) {
    const length = entry.end - entry.start;
    let points = sf2.readPoints(entry.start, entry.end);

    if (entry.linkedSample !== null) {
        const linked = sf2.readPoints(entry.linkedStart, entry.linkedStart + length);
        points = Float64Array.from(points, (point, i) => (point + linked[i]) / 2);
    }

    const loop = entry.loop === null ? null : {start: entry.loop.start - entry.start, end: entry.loop.end - entry.start};
    return Resampler.resample(points, entry.encodeRate / entry.sourceRate, loop);
}

/**
 * Encodes a sample entry from Sf2Bank.convert as a VADPCM compressed AIFC file at aifcPath.  Intermediate files are
 * written to workDirectory.  vadpcm_enc keeps the loop points, and repeats loops shorter than its minimum loop length
 * (800 points), which keeps the number of loop crossings in each audio frame within libultra's limit.
 */
async function encode(sf2, entry, aifcPath, workDirectory) {
    const {points, loop} = preparePoints(sf2, entry);
    const baseName = path.basename(aifcPath, path.extname(aifcPath));
    const aiffPath = path.join(workDirectory, `${baseName}.aiff`);
    const tablePath = path.join(workDirectory, `${baseName}.table`);

    // the AIFF sample rate is not used by the encoder or the runtime, the keymaps are tuned for the exact rate
    AiffWriter.writeFile(aiffPath, points, Math.round(entry.encodeRate), loop);
    await AudioTools.tableDesign(aiffPath, tablePath);
    await AudioTools.vadpcmEncode(tablePath, aiffPath, aifcPath);

    const loops = Aifc.load(aifcPath).loops;
    if (loop === null ? loops.length !== 0 : !validEncodedLoop(loops, loop)) {
        throw new Error(`vadpcm_enc did not keep the loop of ${aifcPath}: expected ${JSON.stringify(loop)}, found ${JSON.stringify(loops.map(l => [l.start, l.end]))}`);
    }
}

/** The encoded loop starts at the same point, and may be lengthened by whole repetitions of the loop */
function validEncodedLoop(loops, loop) {
    const length = loop.end - loop.start;
    return loops.length === 1 && loops[0].start === loop.start && loops[0].end >= loop.end && (loops[0].end - loops[0].start) % length === 0;
}

/**
 * Writes the encoded AIFC file for each sample name (a key of the samples map returned by Sf2Bank.convert) into
 * destDirectory.  Encoded samples are cached in options.cacheDirectory per SoundFont (options.soundFontKey, see
 * soundFontKey) and cache version, and are only encoded when not already cached.  A sample is encoded into a temporary
 * directory and then renamed into the cache, so an interrupted build never leaves an incomplete file there.
 * options.encode replaces encode, for testing.
 * Returns {encoded, cached}: the number of samples which were encoded and which were read from the cache.
 */
async function extract(sf2, samples, names, destDirectory, options) {
    const encodeFunc = options.encode ?? encode;
    const cacheDirectory = path.join(options.cacheDirectory, CacheSubdirectory, options.soundFontKey, `v${CacheVersion}`);
    const counts = {encoded: 0, cached: 0};

    fs.mkdirSync(cacheDirectory, {recursive: true});
    fs.mkdirSync(destDirectory, {recursive: true});

    for (const name of new Set(names)) {
        const entry = samples.get(name);

        if (!entry) {
            throw new Error(`unknown SoundFont sample: ${name}`);
        }

        const cachedPath = path.join(cacheDirectory, name);

        if (fs.existsSync(cachedPath)) {
            counts.cached += 1;
        }
        else {
            if (counts.encoded === 0) {
                console.log("Encoding SoundFont samples, which are cached for later builds...");
            }

            const workDirectory = fs.mkdtempSync(path.join(cacheDirectory, ".encode-"));

            try {
                const encodedPath = path.join(workDirectory, name);
                await encodeFunc(sf2, entry, encodedPath, workDirectory);
                fs.renameSync(encodedPath, cachedPath);
            }
            finally {
                fs.rmSync(workDirectory, {recursive: true, force: true});
            }

            counts.encoded += 1;
        }

        fs.copyFileSync(cachedPath, path.join(destDirectory, name));
    }

    return counts;
}

module.exports = {
    CacheVersion: CacheVersion,
    soundFontKey: soundFontKey,
    preparePoints: preparePoints,
    encode: encode,
    extract: extract
};
