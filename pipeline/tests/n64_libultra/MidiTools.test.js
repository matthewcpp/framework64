// Verifies that MidiType0 and SequenceBank produce the same output as the MIDICVT and SBC tools used by the
// legacy audio container.

const MidiType0 = require("../../n64_libultra/MidiType0");
const SequenceBank = require("../../n64_libultra/SequenceBank");
const { MidiFile } = require("../../n64_libultra/Midi");

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const referenceDir = path.join(__dirname, "reference");
const assetDir = path.join(__dirname, "..", "..", "..", "assets");

// Source directories of the reference music banks, relative to the asset directory.  Must match generate_reference.sh
const musicBankSources = {
    musicbank1: "music/bank1",
    musicbank2: "music/bank2",
    bomb_omb_music: "examples/collision_test/bomb_omb_battlefield/music"
};

function songNames(bank) {
    return JSON.parse(fs.readFileSync(path.join(referenceDir, "music", bank, `${bank}.json`), "utf8"));
}

for (const [bank, sourceDir] of Object.entries(musicBankSources)) {
    for (const song of songNames(bank)) {
        test(`${bank}/${song} type 0 conversion matches reference`, () => {
            // MIDICVT kept program changes on the percussion channel
            const converted = MidiType0.convert(MidiFile.load(path.join(assetDir, sourceDir, `${song}.mid`)), {keepPercussionProgramChanges: true});
            const reference = fs.readFileSync(path.join(referenceDir, "music", bank, "job", `${song}.mid`));
            assert.ok(converted.equals(reference), `${converted.length} bytes, reference ${reference.length} bytes`);
        });

        test(`${bank}/${song} type 0 conversion removes only percussion program changes`, () => {
            const source = MidiFile.load(path.join(assetDir, sourceDir, `${song}.mid`));
            const kept = MidiFile.parse(MidiType0.convert(source, {keepPercussionProgramChanges: true})).tracks[0];
            const removed = MidiFile.parse(MidiType0.convert(source)).tracks[0];

            const isPercussionProgramChange = event => event.isChannelEvent && event.isProgramChange && event.channel === 9;
            const describe = events => events.map(event => [event.tick, event.status, event.metaType, Buffer.from(event.data).toString("hex")]);

            assert.ok(!removed.some(isPercussionProgramChange));
            assert.deepStrictEqual(describe(removed), describe(kept.filter(event => !isPercussionProgramChange(event))));
        });
    }

    test(`${bank} sequence bank matches reference`, () => {
        const sequences = songNames(bank).map(song => fs.readFileSync(path.join(referenceDir, "music", bank, "job", `${song}.cmp`)));
        const sequenceBank = SequenceBank.create(sequences);
        const reference = fs.readFileSync(path.join(referenceDir, "music", bank, `${bank}.sbk`));
        assert.ok(sequenceBank.equals(reference), `${sequenceBank.length} bytes, reference ${reference.length} bytes`);
    });
}

test("sequence data already aligned to 8 bytes is not padded", () => {
    // the 12 byte header (revision, count, one offset/length pair) is padded to 16 bytes
    const sequenceBank = SequenceBank.create([Buffer.alloc(16, 1)]);
    assert.strictEqual(sequenceBank.length, 16 + 16);
    assert.strictEqual(sequenceBank.readInt32BE(4), 16);
    assert.strictEqual(sequenceBank.readInt32BE(8), 16);
});

test("sequences larger than the maximum sequence size are rejected", () => {
    // sizes are checked after padding to 8 bytes
    assert.doesNotThrow(() => SequenceBank.create([Buffer.alloc(32768)], {maxSequenceSize: 32768}));
    assert.doesNotThrow(() => SequenceBank.create([Buffer.alloc(32761)], {maxSequenceSize: 32768}));
    assert.throws(() => SequenceBank.create([Buffer.alloc(32769)], {maxSequenceSize: 32768, names: ["big.cmp"]}), /big\.cmp is 32776 bytes when compressed, the maximum sequence size is 32768 bytes/);
    assert.throws(() => SequenceBank.create([Buffer.alloc(16), Buffer.alloc(40000)], {maxSequenceSize: 32768}), /sequence 1 is 40000 bytes/);
});
