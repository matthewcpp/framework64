const Util = require("../Util");
const Reference = require("./n64_libultra/ReferenceData");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

test("directory listings are sorted by character code", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fw64_util_test_"));
    // names differ by more than case, since macOS filesystems are case insensitive by default
    const names = ["misc_menu_2.ogg", "misc_menu.ogg", "c.ogg", "B.ogg", "erudnext 7.mid", "a.ogg"];
    for (const name of names) {
        fs.writeFileSync(path.join(directory, name), "");
    }

    assert.deepStrictEqual(Util.sortedDirectoryListing(directory), ["B.ogg", "a.ogg", "c.ogg", "erudnext 7.mid", "misc_menu.ogg", "misc_menu_2.ogg"]);
});

test("sorted listings match the order of the reference audio banks", () => {
    // the legacy audio container processed the example banks in sorted order, so sorting does not change their output
    for (const [kind, banks] of Object.entries(Reference.bankSources)) {
        for (const [bank, sourceDir] of Object.entries(banks)) {
            const extensions = kind === "sound" ? new Set([".ogg", ".wav", ".aiff", ".flac"]) : new Set([".mid"]);
            const sorted = Util.sortedDirectoryListing(path.join(Reference.assetDir, sourceDir))
                .filter(file => extensions.has(path.extname(file).toLowerCase()))
                .map(file => path.basename(file, path.extname(file)));

            assert.deepStrictEqual(sorted, Reference.bankContents(kind, bank), `${kind}/${bank}`);
        }
    }
});
