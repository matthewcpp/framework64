const { MidiFile } = require("./Midi");

const fs = require("fs");
const path = require("path");

const PercussionChannel = 9;

// Program of the percussion channel until a (kept) program change, it selects the bank's percussionDefault instrument
const PercussionProgram = -1;

// The synthesizer clamps the pitch ratio of a voice to just under 2.0 (MAX_RATIO in n_resample.c)
const MaxPitchCents = 1200;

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
 *
 * Also unlike json2ins, the instrument for every program selected by a program change is included, even if no notes
 * are played with it (it is written without sounds), unless options.includeAllSelectedInstruments is false.  The libultra
 * sequence players dereference the instrument when processing a program change, so selecting a program which is not in
 * the bank reads through a NULL pointer.
 *
 * When options.outputRate is set, keymaps are retuned for that synthesizer output rate.  The sequence players compute
 * pitch only from the keymap (key - keyBase and detune), so a bank's keymaps are tuned for a specific output rate, which
 * is given by the bank's sampleRate (44100 for the N64 General MIDI bank).  The written bank's sampleRate is set to
 * outputRate.  Notes which require more than the synthesizer's maximum pitch ratio (2.0) are reported in `warnings`,
 * these play flat.
 */
class Json2Ins {
    _bank;
    _filters = Json2Ins._createIndexSets();
    _serialized = null;
    _filtersEnabled = false;
    _output = null;
    _keepPercussionProgramChanges;
    _includeAllSelectedInstruments;
    _outputRate;
    /** pitch adjustment in cents applied to every keymap when retuning for the output rate */
    _retuneCents = 0;

    /** Descriptions of notes in the filtered MIDI files which exceed the maximum pitch of the synthesizer */
    warnings = [];

    constructor(bankData, options = {}) {
        this._bank = bankData;
        this._keepPercussionProgramChanges = options.keepPercussionProgramChanges ?? false;
        this._includeAllSelectedInstruments = options.includeAllSelectedInstruments ?? true;
        this._outputRate = options.outputRate ?? null;

        if (this._outputRate !== null) {
            if (!Number.isInteger(this._outputRate) || this._outputRate <= 0) {
                throw new Error(`outputRate must be a positive integer, found: ${this._outputRate}`);
            }

            // a voice playing at a pitch ratio of 1.0 consumes samples at the output rate, so a lower output rate needs a
            // proportionally higher pitch to produce the same note
            const bankRate = this._bank.bank.sampleRate ?? this._outputRate;
            this._retuneCents = 1200 * Math.log2(bankRate / this._outputRate);
        }
    }

    static load(path, options = {}) {
        return new Json2Ins(JSON.parse(fs.readFileSync(path, "utf8")), options);
    }

    /** Marks the bank objects needed to play all notes, and the instruments selected, in the supplied type 0 MIDI file. */
    filterMidiFile(midiPath) {
        const midiFile = MidiFile.load(midiPath);

        if (midiFile.tracks.length > 1) {
            throw new Error(`Midi file is not Type 0: ${midiPath}`);
        }

        const bank = this._bank.bank;
        const channelPrograms = new Array(16).fill(0);
        const clampedNotes = new Map();

        if (Object.hasOwn(bank, "percussionDefault")) {
            channelPrograms[PercussionChannel] = PercussionProgram;
        }

        for (const event of midiFile.tracks[0]) {
            if (!event.isChannelEvent) {
                continue;
            }

            if (event.isNoteOn) {
                const program = channelPrograms[event.channel];
                const pitchCents = this._addNote(program, event.data[0], event.data[1], midiPath);

                if (pitchCents !== null && pitchCents > MaxPitchCents) {
                    const instrument = this._bank.instruments[this._findInstrument(program, midiPath)].name;
                    const clamped = clampedNotes.get(instrument) ?? {count: 0, maxCents: 0};
                    clamped.count += 1;
                    clamped.maxCents = Math.max(clamped.maxCents, pitchCents - MaxPitchCents);
                    clampedNotes.set(instrument, clamped);
                }
            }

            if (event.isProgramChange && (event.channel !== PercussionChannel || this._keepPercussionProgramChanges)) {
                channelPrograms[event.channel] = event.data[0];

                if (this._includeAllSelectedInstruments) {
                    this._filters.instruments.add(this._findInstrument(event.data[0], midiPath));
                }
            }
        }

        for (const [instrument, clamped] of clampedNotes) {
            this.warnings.push(`${path.basename(midiPath)}: ${clamped.count} note(s) using instrument ${instrument} exceed the maximum pitch and will play up to ${(clamped.maxCents / 100).toFixed(1)} semitones flat`);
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

    /** Returns the index of the instrument for a program, or of the percussionDefault instrument for PercussionProgram */
    _findInstrument(program, midiPath) {
        const bank = this._bank.bank;

        // percussionDefault is an instrument index, which may be the same number as an unrelated program
        if (program === PercussionProgram) {
            return bank.percussionDefault;
        }

        for (const instrument of bank.instruments) {
            if (instrument.program === program) {
                return instrument.instrument;
            }
        }

        throw new Error(`${path.basename(midiPath)}: program ${program} is not in the instrument bank`);
    }

    /** Marks the objects needed to play a note, returns the pitch of the note relative to the sample in cents, or null if no sound plays it */
    _addNote(program, note, velocity, midiPath) {
        const instrumentIndex = this._findInstrument(program, midiPath);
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

                const retuned = this._retunedKeymap(keymap);
                return (note - retuned.keyBase) * 100 + retuned.detune;
            }
        }

        return null;
    }

    /** Returns the keymap adjusted for the output rate.  detune is kept within the +/- 50 cent range supported by ic */
    _retunedKeymap(keymap) {
        if (this._retuneCents === 0) {
            return keymap;
        }

        const cents = keymap.detune + this._retuneCents;
        const semitones = Math.round(cents / 100);
        const retuned = Object.assign({}, keymap, {keyBase: keymap.keyBase - semitones, detune: Math.round(cents - semitones * 100)});

        if (retuned.keyBase < 0 || retuned.keyBase > 127) {
            throw new Error(`keymap ${keymap.name}: keyBase ${keymap.keyBase} is out of range after retuning for an output rate of ${this._outputRate}`);
        }

        return retuned;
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

        const keymap = this._retunedKeymap(this._bank.keymaps[keymapIndex]);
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
            else if (key === "sampleRate" && this._outputRate !== null) {
                // the keymaps have been tuned for the output rate
                this._writeItemLine(key, this._outputRate);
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
