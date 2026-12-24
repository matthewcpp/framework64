// Verifies that the JS port of json2ins produces the same .ins files as the original C++ tool.
// Music bank tests require the N64 General MIDI bank: set FW64_N64_GM_DIR to the extracted n64_gm directory
// (this is set automatically in the n64_libultra container).

const Json2Ins = require("../../n64_libultra/Json2Ins");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const referenceDir = path.join(__dirname, "reference");

function bankNames(kind) {
    return fs.readdirSync(path.join(referenceDir, kind)).sort();
}

for (const bank of bankNames("sound")) {
    test(`sound bank ${bank} matches reference .ins`, () => {
        const jobDir = path.join(referenceDir, "sound", bank, "job");
        const json2ins = Json2Ins.load(path.join(jobDir, `${bank}.json`));

        assert.strictEqual(json2ins.toIns(), fs.readFileSync(path.join(jobDir, `${bank}.ins`), "utf8"));
    });
}

const gmDir = process.env.FW64_N64_GM_DIR;
const gmSkipReason = gmDir ? false : "FW64_N64_GM_DIR is not set";

for (const bank of bankNames("music")) {
    test(`music bank ${bank} matches reference .ins`, {skip: gmSkipReason}, () => {
        const bankDir = path.join(referenceDir, "music", bank);
        const jobDir = path.join(bankDir, "job");
        // json2ins honoured program changes on the percussion channel
        const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"), {keepPercussionProgramChanges: true});

        // the reference bank json lists the songs in the order they were processed
        for (const song of JSON.parse(fs.readFileSync(path.join(bankDir, `${bank}.json`), "utf8"))) {
            json2ins.filterMidiFile(path.join(jobDir, `${song}.mid`));
        }

        assert.strictEqual(json2ins.toIns(), fs.readFileSync(path.join(jobDir, `${bank}.ins`), "utf8"));
    });

    test(`music bank ${bank} includes the drum kit for percussion notes`, {skip: gmSkipReason}, () => {
        const bankDir = path.join(referenceDir, "music", bank);
        const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"));

        for (const song of JSON.parse(fs.readFileSync(path.join(bankDir, `${bank}.json`), "utf8"))) {
            json2ins.filterMidiFile(path.join(bankDir, "job", `${song}.mid`));
        }

        // every example bank plays notes on the percussion channel.  Program changes on that channel previously caused
        // the drum notes to be looked up in a melodic instrument, which removed the kit from musicbank2
        const ins = json2ins.toIns();
        assert.match(ins, /^instrument Standard_Kit$/m);
        assert.match(ins, /^    percussionDefault = Standard_Kit;$/m);
    });
}
