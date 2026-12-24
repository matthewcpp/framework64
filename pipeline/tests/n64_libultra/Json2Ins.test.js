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
        // json2ins honoured program changes on the percussion channel, and only included instruments which play notes
        const legacyOptions = {keepPercussionProgramChanges: true, includeAllSelectedInstruments: false};
        const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"), legacyOptions);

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

/** Returns the properties of an object in .ins text */
function insObject(ins, type, name) {
    const match = ins.match(new RegExp(`^${type} ${name}\\n\\{\\n([^}]*)\\}`, "m"));
    assert.ok(match, `${type} ${name} not found`);
    return Object.fromEntries([...match[1].matchAll(/^    (\w+) = (-?\w+);$/gm)].map(m => [m[1], isNaN(m[2]) ? m[2] : Number(m[2])]));
}

/** Writes a type 0 MIDI file which selects a program on channel 1 and plays a single note */
function writeSingleNoteMidi(program, note) {
    const events = Buffer.from([0x00, 0xc0, program, 0x00, 0x90, note, 0x64, 0x60, 0x80, note, 0x00, 0x00, 0xff, 0x2f, 0x00]);
    const header = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, events.length]);
    const midiPath = path.join(fs.mkdtempSync(path.join(require("os").tmpdir(), "fw64_json2ins_test_")), "note.mid");
    fs.writeFileSync(midiPath, Buffer.concat([header, events]));
    return midiPath;
}

test("keymaps are retuned for the audio output rate", {skip: gmSkipReason}, () => {
    const midiPath = writeSingleNoteMidi(46, 76); // harp, E5
    const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"), {outputRate: 32000});
    json2ins.filterMidiFile(midiPath);
    const ins = json2ins.toIns();

    // 1200 * log2(44100 / 32000) = 555 cents: keyBase 93 - 6, detune 0 - 45
    assert.deepStrictEqual(insObject(ins, "keymap", "Harp00Key"), {detune: -45, keyBase: 87, keyMax: 105, keyMin: 0, velocityMax: 127, velocityMin: 0});
    assert.strictEqual(insObject(ins, "bank", "GenMidiBank").sampleRate, 32000);
    assert.deepStrictEqual(json2ins.warnings, []);
});

test("an output rate matching the bank's tuning leaves keymaps unchanged", {skip: gmSkipReason}, () => {
    for (const bank of bankNames("music")) {
        const bankDir = path.join(referenceDir, "music", bank);
        const legacyOptions = {keepPercussionProgramChanges: true, includeAllSelectedInstruments: false, outputRate: 44100};
        const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"), legacyOptions);

        for (const song of JSON.parse(fs.readFileSync(path.join(bankDir, `${bank}.json`), "utf8"))) {
            json2ins.filterMidiFile(path.join(bankDir, "job", `${song}.mid`));
        }

        assert.strictEqual(json2ins.toIns(), fs.readFileSync(path.join(bankDir, "job", `${bank}.ins`), "utf8"), bank);
    }
});

test("notes exceeding the maximum pitch after retuning are reported", {skip: gmSkipReason}, () => {
    // harp keyBase 93 becomes 87 - 45 cents: note 104 is (104 - 87) * 100 - 45 = 1655 cents, above the 1200 cent limit
    const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"), {outputRate: 32000});
    json2ins.filterMidiFile(writeSingleNoteMidi(46, 104));

    assert.strictEqual(json2ins.warnings.length, 1);
    assert.match(json2ins.warnings[0], /note\.mid: 1 note\(s\) using instrument Harp exceed the maximum pitch and will play up to 4\.5 semitones flat/);
});

test("the example songs do not exceed the maximum pitch at the audio output rate", {skip: gmSkipReason}, () => {
    for (const bank of bankNames("music")) {
        const bankDir = path.join(referenceDir, "music", bank);
        const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"), {outputRate: 32000});

        for (const song of JSON.parse(fs.readFileSync(path.join(bankDir, `${bank}.json`), "utf8"))) {
            json2ins.filterMidiFile(path.join(bankDir, "job", `${song}.mid`));
        }

        assert.deepStrictEqual(json2ins.warnings, [], bank);
    }
});
