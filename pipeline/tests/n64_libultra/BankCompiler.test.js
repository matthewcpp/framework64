// Verifies that BankCompiler produces the same .ctl and .tbl files as the PC version of ic used by the legacy
// audio container.  Music bank tests require the N64 General MIDI bank: set FW64_N64_GM_DIR to the extracted
// n64_gm directory (this is set automatically in the n64_libultra container).

const BankCompiler = require("../../n64_libultra/BankCompiler");
const Json2Ins = require("../../n64_libultra/Json2Ins");
const Reference = require("./ReferenceData");
const { MidiFile } = require("../../n64_libultra/Midi");
const os = require("os");

const { test } = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const referenceDir = path.join(__dirname, "reference");

function sha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

/** Reference files larger than the commit limit are stored as a .sha256 file */
function referenceSha256(relativePath) {
    const filePath = path.join(referenceDir, relativePath);
    return fs.existsSync(filePath) ? sha256(fs.readFileSync(filePath)) : fs.readFileSync(filePath + ".sha256", "utf8").trim();
}

function assertMatchesReference(result, kind, bank) {
    const referenceCtl = fs.readFileSync(path.join(referenceDir, kind, bank, `${bank}.ctl`));
    assert.strictEqual(result.ctl.length, referenceCtl.length, "ctl size");
    assert.ok(result.ctl.equals(referenceCtl), "ctl contents");
    assert.strictEqual(sha256(result.tbl), referenceSha256(path.join(kind, bank, `${bank}.tbl`)), "tbl contents");
}

function bankNames(kind) {
    return fs.readdirSync(path.join(referenceDir, kind)).sort();
}

for (const bank of bankNames("sound")) {
    test(`sound bank ${bank} matches reference .ctl and .tbl`, () => {
        const jobDir = path.join(referenceDir, "sound", bank, "job");
        const result = BankCompiler.compileFile(path.join(jobDir, `${bank}.ins`));
        assertMatchesReference(result, "sound", bank);
    });
}

const gmDir = process.env.FW64_N64_GM_DIR;
const gmSkipReason = gmDir ? false : "FW64_N64_GM_DIR is not set";

for (const bank of bankNames("music")) {
    test(`music bank ${bank} matches reference .ctl and .tbl`, {skip: gmSkipReason}, () => {
        const insPath = path.join(referenceDir, "music", bank, "job", `${bank}.ins`);
        // sample paths in the filtered .ins file are relative to the general midi bank directory
        const result = BankCompiler.compileFile(insPath, gmDir);
        assertMatchesReference(result, "music", bank);
    });
}

// Compiling the complete bank exercises every instrument, sound and shared sample in the General MIDI bank.
// Generate the reference with: generate_reference.sh gm
const gmReferenceExists = fs.existsSync(path.join(referenceDir, "gm", "n64_gm", "n64_gm.ctl"));

test("complete General MIDI bank matches reference .ctl and .tbl", {skip: gmSkipReason || (gmReferenceExists ? false : "gm reference has not been generated")}, () => {
    const result = BankCompiler.compileFile(path.join(gmDir, "n64_gm.ins"));
    assertMatchesReference(result, "gm", "n64_gm");
});

for (const bank of bankNames("music")) {
    test(`music bank ${bank} has an instrument for every selected program`, {skip: gmSkipReason}, () => {
        const jobDir = path.join(referenceDir, "music", bank, "job");
        const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"));
        const selected = new Set();

        for (const song of Reference.bankContents("music", bank)) {
            json2ins.filterMidiFile(path.join(jobDir, `${song}.mid`));
            Reference.selectedPrograms(MidiFile.load(path.join(jobDir, `${song}.mid`))).forEach(program => selected.add(program));
        }

        const insPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fw64_bank_test_")), `${bank}.ins`);
        json2ins.writeIns(insPath);
        const instruments = Reference.ctlInstruments(BankCompiler.compileFile(insPath, gmDir).ctl);

        // the sequence players dereference the instrument of every program change, an empty slot is a NULL pointer
        for (const program of selected) {
            assert.ok(program >= instruments.length || instruments[program] !== null, `program ${program} has no instrument`);
        }
    });
}

test("instruments selected without playing notes are written without sounds", {skip: gmSkipReason}, () => {
    // erudnext 7 only plays notes with programs 46 and 101, programs 14, 60 and 73 are selected on channels which never
    // play a note
    const jobDir = path.join(referenceDir, "music", "musicbank1", "job");
    const json2ins = Json2Ins.load(path.join(gmDir, "n64_gm.json"));
    json2ins.filterMidiFile(path.join(jobDir, "erudnext 7.mid"));

    const insPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fw64_bank_test_")), "erudnext.ins");
    json2ins.writeIns(insPath);
    const instruments = Reference.ctlInstruments(BankCompiler.compileFile(insPath, gmDir).ctl);

    for (const program of [14, 60, 73]) {
        assert.strictEqual(instruments[program].soundCount, 0, `program ${program}`);
    }
    for (const program of [46, 101]) {
        assert.ok(instruments[program].soundCount > 0, `program ${program}: instruments which play notes keep their sounds`);
    }
});
