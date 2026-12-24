const { MidiFile } = require("./Midi");

const fs = require("fs");

const PercussionChannel = 9;

/**
 * Converts a JSON instrument bank description into the SGI .ins format.
 * When MIDI files are supplied via filterMidiFile, only the instruments, sounds, keymaps and envelopes needed to play
 * the notes in those files are written.  If no MIDI files are supplied, the entire bank is written.
 *
 * This is a port of the json2ins tool from framework64-audio-container and produces identical output.
 * Note that object keys are written in sorted order to match the original implementation.
 *
 * Unlike json2ins, program changes on the percussion channel (MIDI channel 10) are ignored unless
 * options.keepPercussionProgramChanges is set, so that the drum kit is included for percussion notes.
 * This matches MidiType0, which removes them from the sequence.
 */
class Json2Ins {
    _bank;
    _filters = Json2Ins._createIndexSets();
    _serialized = null;
    _filtersEnabled = false;
    _output = null;
    _keepPercussionProgramChanges;

    constructor(bankData, options = {}) {
        this._bank = bankData;
        this._keepPercussionProgramChanges = options.keepPercussionProgramChanges ?? false;
    }

    static load(path, options = {}) {
        return new Json2Ins(JSON.parse(fs.readFileSync(path, "utf8")), options);
    }

    /** Marks the bank objects needed to play all notes in the supplied type 0 MIDI file. */
    filterMidiFile(midiPath) {
        const midiFile = MidiFile.load(midiPath);

        if (midiFile.tracks.length > 1) {
            throw new Error(`Midi file is not Type 0: ${midiPath}`);
        }

        const bank = this._bank.bank;
        const channelPrograms = new Array(16).fill(0);

        if (Object.hasOwn(bank, "percussionDefault")) {
            channelPrograms[PercussionChannel] = bank.percussionDefault;
        }

        for (const event of midiFile.tracks[0]) {
            if (!event.isChannelEvent) {
                continue;
            }

            if (event.isNoteOn) {
                this._addNote(channelPrograms[event.channel], event.data[0], event.data[1]);
            }

            if (event.isProgramChange && (event.channel !== PercussionChannel || this._keepPercussionProgramChanges)) {
                channelPrograms[event.channel] = event.data[0];
            }
        }
    }

    writeIns(path) {
        fs.writeFileSync(path, this.toIns());
    }

    toIns() {
        const filters = this._filters;
        this._filtersEnabled = filters.envelopes.size + filters.keymaps.size + filters.sounds.size + filters.instruments.size > 0;
        this._serialized = Json2Ins._createIndexSets();
        this._output = [];

        this._writeBank(this._bank.bank);

        return this._output.join("");
    }

    static _createIndexSets() {
        return {
            keymaps: new Set(),
            envelopes: new Set(),
            sounds: new Set(),
            instruments: new Set()
        };
    }

    _findInstrument(program) {
        const bank = this._bank.bank;

        for (const instrument of bank.instruments) {
            if (instrument.program === program) {
                return instrument.instrument;
            }
        }

        if (Object.hasOwn(bank, "percussionDefault") && bank.percussionDefault === program) {
            return bank.percussionDefault;
        }

        throw new Error(`Instrument ${program} not present`);
    }

    _addNote(program, note, velocity) {
        const instrumentIndex = this._findInstrument(program);
        const instrument = this._bank.instruments[instrumentIndex];

        // the first sound whose keymap accepts the note is the one that will be played
        for (const soundIndex of instrument.sounds) {
            const sound = this._bank.sounds[soundIndex];
            const keymap = this._bank.keymaps[sound.keymap];

            if (note >= keymap.keyMin && note <= keymap.keyMax && velocity >= keymap.velocityMin && velocity <= keymap.velocityMax) {
                this._filters.instruments.add(instrumentIndex);
                this._filters.sounds.add(soundIndex);
                this._filters.keymaps.add(sound.keymap);
                this._filters.envelopes.add(sound.envelope);
                return;
            }
        }
    }

    _shouldWrite(index, filterSet, serializedSet) {
        if (serializedSet.has(index)) {
            return false;
        }

        return this._filtersEnabled ? filterSet.has(index) : true;
    }

    _objectStart(type, name) {
        this._output.push(`${type} ${name}\n{\n`);
    }

    _objectEnd() {
        this._output.push("}\n\n");
    }

    _writeItemLine(key, value) {
        this._output.push(`    ${key} = ${value};\n`);
    }

    /** Writes all integer properties of an object in sorted key order, skipping the supplied keys. */
    _writeIntegerItems(object, skipKeys) {
        for (const key of Object.keys(object).sort()) {
            if (!skipKeys.has(key)) {
                this._writeItemLine(key, Math.trunc(object[key]));
            }
        }
    }

    _writeEnvelope(envelopeIndex) {
        if (!this._shouldWrite(envelopeIndex, this._filters.envelopes, this._serialized.envelopes)) {
            return;
        }

        const envelope = this._bank.envelopes[envelopeIndex];
        this._objectStart("envelope", envelope.name);
        this._writeIntegerItems(envelope, new Set(["name"]));
        this._objectEnd();

        this._serialized.envelopes.add(envelopeIndex);
    }

    _writeKeymap(keymapIndex) {
        if (!this._shouldWrite(keymapIndex, this._filters.keymaps, this._serialized.keymaps)) {
            return;
        }

        const keymap = this._bank.keymaps[keymapIndex];
        this._objectStart("keymap", keymap.name);
        this._writeIntegerItems(keymap, new Set(["name"]));
        this._objectEnd();

        this._serialized.keymaps.add(keymapIndex);
    }

    _writeSound(soundIndex) {
        if (!this._shouldWrite(soundIndex, this._filters.sounds, this._serialized.sounds)) {
            return;
        }

        const sound = this._bank.sounds[soundIndex];
        this._writeEnvelope(sound.envelope);
        this._writeKeymap(sound.keymap);

        this._objectStart("sound", sound.name);
        for (const key of Object.keys(sound).sort()) {
            if (key === "name") {
                continue;
            }

            if (key === "use") {
                this._output.push(`    use ("${sound.use}");\n`);
            }
            else if (key === "keymap") {
                this._writeItemLine(key, this._bank.keymaps[sound.keymap].name);
            }
            else if (key === "envelope") {
                this._writeItemLine(key, this._bank.envelopes[sound.envelope].name);
            }
            else {
                this._writeItemLine(key, Math.trunc(sound[key]));
            }
        }
        this._objectEnd();

        this._serialized.sounds.add(soundIndex);
    }

    _writeInstrument(instrumentIndex) {
        if (!this._shouldWrite(instrumentIndex, this._filters.instruments, this._serialized.instruments)) {
            return;
        }

        const instrument = this._bank.instruments[instrumentIndex];

        for (const soundIndex of instrument.sounds) {
            this._writeSound(soundIndex);
        }

        this._objectStart("instrument", instrument.name);
        this._writeIntegerItems(instrument, new Set(["name", "sounds"]));

        for (const soundIndex of instrument.sounds) {
            if (this._serialized.sounds.has(soundIndex)) {
                this._writeItemLine("sound", this._bank.sounds[soundIndex].name);
            }
        }
        this._objectEnd();

        this._serialized.instruments.add(instrumentIndex);
    }

    _writeBank(bank) {
        for (const entry of bank.instruments) {
            this._writeInstrument(entry.instrument);
        }

        if (Object.hasOwn(bank, "percussionDefault")) {
            this._writeInstrument(bank.percussionDefault);
        }

        this._objectStart("bank", bank.name);

        for (const key of Object.keys(bank).sort()) {
            if (key === "name" || key === "instruments") {
                continue;
            }

            if (key === "percussionDefault") {
                if (this._serialized.instruments.has(bank.percussionDefault)) {
                    this._writeItemLine(key, this._bank.instruments[bank.percussionDefault].name);
                }
            }
            else {
                this._writeItemLine(key, Math.trunc(bank[key]));
            }
        }

        for (const entry of bank.instruments) {
            if (this._serialized.instruments.has(entry.instrument)) {
                this._output.push(`    instrument [${entry.program}] = ${this._bank.instruments[entry.instrument].name};\n`);
            }
        }

        this._objectEnd();
    }
}

module.exports = Json2Ins;
