// Verifies how music bank soundFont values are resolved to local files: asset relative paths, and URLs downloaded into
// the cache directory.  Downloads use a fake fetch function, so these tests do not access the network.

const SoundFontSource = require("../../n64_libultra/SoundFontSource");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

/** Returns the bytes of a file with a valid SF2 header, the remaining chunks are not needed */
function sf2Data() {
    const data = Buffer.alloc(32);
    data.write("RIFF", 0, "latin1");
    data.writeUInt32LE(data.length - 8, 4);
    data.write("sfbk", 8, "latin1");
    data.write("LIST", 12, "latin1");
    return data;
}

function tempDirectory() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "fw64_soundfont_test_"));
}

/** Returns a fetch function that responds with the supplied body and status, and records the requested URLs */
function fakeFetch(body, status = 200) {
    const fetchFunc = async url => {
        fetchFunc.requests.push(url);
        return new Response(body, {status: status});
    };
    fetchFunc.requests = [];
    return fetchFunc;
}

const driveUrl = "https://drive.google.com/uc?export=download&id=1t7gVlWR_HDQ17UpqrCr24VeljtL9TYEV";

test("an asset relative soundFont path resolves to the file in the asset directory", async () => {
    const assetDir = tempDirectory();
    fs.mkdirSync(path.join(assetDir, "soundfonts"));
    fs.writeFileSync(path.join(assetDir, "soundfonts", "test.sf2"), sf2Data());

    const resolved = await SoundFontSource.resolve("soundfonts/test.sf2", assetDir, tempDirectory());
    assert.strictEqual(resolved, path.join(assetDir, "soundfonts", "test.sf2"));
});

test("a missing asset relative soundFont fails", async () => {
    await assert.rejects(SoundFontSource.resolve("missing.sf2", tempDirectory(), tempDirectory()), /does not exist/);
});

test("a soundFont that is not an SF2 file fails", async () => {
    const assetDir = tempDirectory();
    fs.writeFileSync(path.join(assetDir, "song.mid"), Buffer.from("MThd\0\0\0\x06\0\0\0\x01\0\x60"));
    fs.writeFileSync(path.join(assetDir, "short.sf2"), Buffer.from("RIFF"));

    await assert.rejects(SoundFontSource.resolve("song.mid", assetDir, tempDirectory()), /not an SF2 file/);
    await assert.rejects(SoundFontSource.resolve("short.sf2", assetDir, tempDirectory()), /not an SF2 file/);
});

test("an invalid soundFont value fails", async () => {
    for (const value of ["", null, 3, {path: "test.sf2"}]) {
        await assert.rejects(SoundFontSource.resolve(value, tempDirectory(), tempDirectory()), /soundFont must be/);
    }
});

test("only http and https values are URLs", () => {
    assert.ok(SoundFontSource.isUrl("https://example.com/test.sf2"));
    assert.ok(SoundFontSource.isUrl("HTTP://example.com/test.sf2"));
    assert.ok(!SoundFontSource.isUrl("soundfonts/test.sf2"));
    assert.ok(!SoundFontSource.isUrl("ftp://example.com/test.sf2"));
});

test("a URL soundFont is downloaded once and then read from the cache", async () => {
    const cacheDir = tempDirectory();
    const fetchFunc = fakeFetch(sf2Data());

    const first = await SoundFontSource.resolve(driveUrl, tempDirectory(), cacheDir, {fetch: fetchFunc});
    const second = await SoundFontSource.resolve(driveUrl, tempDirectory(), cacheDir, {fetch: fetchFunc});

    assert.deepStrictEqual(fetchFunc.requests, [driveUrl]);
    assert.strictEqual(first, second);
    assert.strictEqual(path.dirname(first), path.join(cacheDir, "soundfonts"));
    assert.ok(fs.readFileSync(first).equals(sf2Data()));
    assert.deepStrictEqual(fs.readdirSync(path.join(cacheDir, "soundfonts")), [path.basename(first)]);
});

test("cached SoundFont names use a hash of the URL, and the URL's .sf2 file name when it has one", () => {
    const named = SoundFontSource.cachePath("https://example.com/fonts/GeneralUser%20GS%20v1.471.sf2", "/cache");
    assert.match(path.basename(named), /^[0-9a-f]{16}-GeneralUser GS v1\.471\.sf2$/);

    const drive = SoundFontSource.cachePath(driveUrl, "/cache");
    assert.match(path.basename(drive), /^[0-9a-f]{16}\.sf2$/);
    assert.strictEqual(path.dirname(drive), path.join("/cache", "soundfonts"));

    // the hash covers the whole URL, so links that differ only in the query do not collide
    assert.notStrictEqual(SoundFontSource.cachePath(driveUrl.replace(/id=.*$/, "id=another_file"), "/cache"), drive);
});

test("a download that returns an HTML page fails and is not cached", async () => {
    const cacheDir = tempDirectory();
    const fetchFunc = fakeFetch("<!DOCTYPE html><html><body>Google Drive can't scan this file for viruses.</body></html>");

    await assert.rejects(SoundFontSource.resolve(driveUrl, tempDirectory(), cacheDir, {fetch: fetchFunc}), /HTML page.*drive\.usercontent\.google\.com/s);
    assert.deepStrictEqual(fs.readdirSync(path.join(cacheDir, "soundfonts")), []);
});

test("a download that fails is not cached", async () => {
    const cacheDir = tempDirectory();

    await assert.rejects(SoundFontSource.resolve(driveUrl, tempDirectory(), cacheDir, {fetch: fakeFetch("not found", 404)}), /HTTP status 404/);
    await assert.rejects(SoundFontSource.resolve(driveUrl, tempDirectory(), cacheDir, {fetch: async () => { throw new Error("getaddrinfo ENOTFOUND"); }}), /ENOTFOUND/);
    assert.deepStrictEqual(fs.readdirSync(path.join(cacheDir, "soundfonts")), []);
});
