const N64Defs = require("./N64Defs");
const Sf2File = require("./Sf2File");

const crypto = require("crypto");

const { Generator, SampleType } = Sf2File;

// Instrument level generator defaults (SoundFont 2.04 specification, section 8.1.3) for the generators used here.
// Generators which are not listed default to 0.
const Defaults = new Map([
    [Generator.delayVolEnv, -12000],
    [Generator.attackVolEnv, -12000],
    [Generator.holdVolEnv, -12000],
    [Generator.decayVolEnv, -12000],
    [Generator.releaseVolEnv, -12000],
    [Generator.scaleTuning, 100],
    [Generator.overridingRootKey, -1]
]);

// Valid ranges of the generators used here (section 8.1.3), combined values are clamped to them
const Ranges = new Map([
    [Generator.pan, [-500, 500]],
    [Generator.delayVolEnv, [-12000, 5000]],
    [Generator.attackVolEnv, [-12000, 8000]],
    [Generator.holdVolEnv, [-12000, 5000]],
    [Generator.decayVolEnv, [-12000, 8000]],
    [Generator.sustainVolEnv, [0, 1440]],
    [Generator.releaseVolEnv, [-12000, 8000]],
    [Generator.keynumToVolEnvHold, [-1200, 1200]],
    [Generator.keynumToVolEnvDecay, [-1200, 1200]],
    [Generator.initialAttenuation, [0, 1440]],
    [Generator.coarseTune, [-120, 120]],
    [Generator.fineTune, [-99, 99]],
    [Generator.scaleTuning, [0, 1200]],
    [Generator.overridingRootKey, [-1, 127]]
]);

// Generators which are not valid at the preset level, and are ignored there (section 8.5)
const InstrumentOnly = new Set([
    Generator.startAddrsOffset, Generator.endAddrsOffset, Generator.startloopAddrsOffset, Generator.endloopAddrsOffset,
    Generator.startAddrsCoarseOffset, Generator.endAddrsCoarseOffset, Generator.startloopAddrsCoarseOffset,
    Generator.endloopAddrsCoarseOffset, Generator.keynum, Generator.velocity, Generator.sampleModes,
    Generator.exclusiveClass, Generator.overridingRootKey, Generator.sampleID
]);

const FullRange = {lo: 0, hi: 127};
const DrumBank = 128;
const MaxSustain = 1000; // centibels of attenuation, the specification treats 100 dB as silence

/*
    Scale applied to the initialAttenuation generator when it is converted to a sound's volume.

    The SoundFont specification defines initialAttenuation in centibels, but the EMU sound cards the format was created
    for (Sound Blaster AWE32 and Live) applied only 0.4 of it, and FluidSynth (which renders MIDI in VLC, among others)
    does the same by default.  Most General MIDI SoundFonts, including GeneralUser GS and FluidR3, were balanced by ear
    on such players, so applying the full specified attenuation makes heavily attenuated instruments far too quiet
    compared with the others.  For example GeneralUser's strings are attenuated by about 15 dB, which buried them under
    the brass in gfaydark (volume 23 against 127); with this scale they are attenuated by about 6 dB (volume 64).
    This is a property of the player a SoundFont was balanced on, not of a particular SoundFont, so it applies to all of
    them.  A SoundFont balanced on a player that follows the specification exactly would need a scale of 1.
    Only initialAttenuation is scaled, the volume envelope's sustain level is not.
*/
const AttenuationScale = 0.4;

/*
    Default maximum release time of a sound, in seconds.

    This is a limit of the N64, not of a SoundFont.  The compact sequence player has a fixed number of voices
    (NU_AU_SEQ_VOICE_MAX, 24) and never steals one: when every voice is in use, a new note is silently dropped
    (__n_mapVoice in n_seqplayer.c).  A voice is held until its release ends, so long releases fill the voices.
    SoundFonts are designed for players with many voices (FluidSynth has 256), with releases such as 1.5 s for
    GeneralUser's strings, while the N64 General MIDI bank uses 0.2 to 0.4 s.  In gfaydark, GeneralUser's releases
    dropped about three quarters of the notes, most of the French horn part among them; with this limit about as many
    are dropped as with the N64 General MIDI bank.  A sparse song can afford a longer limit (the maxReleaseTime option).
*/
const DefaultMaxReleaseTime = 0.25;

// The resampler clamps the pitch ratio of a voice to just under 2.0 (MAX_RATIO in n_resample.c)
const MaxPitchRatio = 2;

/**
 * Converts the General MIDI presets of a SoundFont to the JSON instrument bank description used by Json2Ins (the
 * format of n64_gm.json).  Bank 0 presets become programs 0-127 and bank 128 preset 0 becomes the drum kit
 * (percussionDefault).  Presets in other banks are ignored.
 *
 * libultra plays a single sound per note, and finds it with a binary search over the instrument's sounds (see
 * lookupSound), so each instrument's keyboard is divided into key columns, each holding non-overlapping velocity
 * layers, and overlapping SoundFont zones are reduced to one sound.  Linked stereo samples are mixed to mono.
 *
 * Sounds refer to virtual sample files, which are described by the returned samples map and must be extracted and
 * encoded before compiling the bank.  Each sample is encoded at min(its rate, maxSampleRate), and keymaps are tuned for
 * the synthesizer output rate, which is the returned bank's sampleRate.
 *
 * Returns {bank, samples, warnings, warningsByInstrument}.  warnings lists every warning, and warningsByInstrument maps
 * an instrument name to the warnings produced while converting it, so that a bank can report only the warnings of the
 * instruments it uses.  samples maps each virtual file name to
 * {sample, linkedSample, linkedStart, start, end, loop, sourceRate, encodeRate}: indices into sf2.samples (linkedSample
 * and linkedStart are null for mono sounds), the sample point range in the SoundFont's sample data (the linked sample
 * has the same length, starting at linkedStart), the loop range ({start, end}, or null for one-shot sounds) and the
 * rates.  Loop points are in the same sample data positions as start and end.  encodeRate is the exact rate the
 * keymaps are tuned for, and may be fractional for resampled loops.
 */
function convert(sf2, options = {}) {
    const outputRate = options.outputRate ?? N64Defs.AudioOutputRate;
    const maxSampleRate = options.maxSampleRate ?? outputRate;
    const maxReleaseTime = options.maxReleaseTime ?? DefaultMaxReleaseTime;

    for (const [name, value] of [["outputRate", outputRate], ["maxSampleRate", maxSampleRate]]) {
        if (!Number.isInteger(value) || value <= 0) {
            throw new Error(`${name} must be a positive integer, found: ${value}`);
        }
    }

    if (!(typeof maxReleaseTime === "number" && maxReleaseTime > 0)) {
        throw new Error(`maxReleaseTime must be a positive number of seconds, found: ${maxReleaseTime}`);
    }

    return new Converter(sf2, outputRate, maxSampleRate, maxReleaseTime).convert();
}

/**
 * Returns the index of the sound that libultra plays for a note on an instrument of a bank produced by convert, or
 * null if no sound plays it.  This is a port of the binary search in __n_lookupSoundQuick (n_seqplayer.c).
 */
function lookupSound(bank, instrumentIndex, key, velocity) {
    const sounds = bank.instruments[instrumentIndex].sounds;
    let l = 1;
    let r = sounds.length;

    while (r >= l) {
        const i = Math.floor((l + r) / 2);
        const keymap = bank.keymaps[bank.sounds[sounds[i - 1]].keymap];

        if (key >= keymap.keyMin && key <= keymap.keyMax && velocity >= keymap.velocityMin && velocity <= keymap.velocityMax) {
            return sounds[i - 1];
        }
        else if (key < keymap.keyMin || (velocity < keymap.velocityMin && key <= keymap.keyMax)) {
            r = i - 1;
        }
        else {
            l = i + 1;
        }
    }

    return null;
}

function clamp(value, [min, max]) {
    return Math.min(max, Math.max(min, value));
}

function intersectRange(a, b) {
    const range = {lo: Math.max(a.lo, b.lo), hi: Math.min(a.hi, b.hi)};
    return range.lo <= range.hi ? range : null;
}

/** Converts absolute timecents to microseconds */
function timecentsToMicroseconds(timecents) {
    return timecents <= -32768 ? 0 : Math.round(1e6 * Math.pow(2, timecents / 1200));
}

function identifier(name) {
    return name.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
}

class Converter {
    _sf2;
    _outputRate;
    _maxSampleRate;
    /** in microseconds */
    _maxReleaseTime;

    _bank = {envelopes: [], keymaps: [], sounds: [], instruments: [], bank: null};
    _samples = new Map();
    _warnings = [];
    _warningsByInstrument = new Map();
    /** envelope JSON to its index, so that identical envelopes are shared */
    _envelopeIndices = new Map();
    _nextCandidateId = 0;

    constructor(sf2, outputRate, maxSampleRate, maxReleaseTime) {
        this._sf2 = sf2;
        this._outputRate = outputRate;
        this._maxSampleRate = maxSampleRate;
        this._maxReleaseTime = Math.round(maxReleaseTime * 1e6);
    }

    convert() {
        const programs = new Map();
        let drumKit = null;

        for (const preset of this._sf2.presets) {
            const isProgram = preset.bank === 0 && preset.program < 128;
            const isDrumKit = preset.bank === DrumBank && preset.program === 0;

            if (!isProgram && !isDrumKit) {
                continue;
            }

            if ((isProgram && programs.has(preset.program)) || (isDrumKit && drumKit !== null)) {
                this._warnings.push(`preset ${preset.name} (bank ${preset.bank}, program ${preset.program}) is a duplicate and is ignored`);
                continue;
            }

            if (isProgram) {
                programs.set(preset.program, preset);
            }
            else {
                drumKit = preset;
            }
        }

        const bankInstruments = [];
        for (const program of [...programs.keys()].sort((a, b) => a - b)) {
            const prefix = `p${String(program).padStart(3, "0")}`;
            bankInstruments.push({program: program, instrument: this._addInstrument(programs.get(program), prefix)});
        }

        this._bank.bank = {name: "SoundFontBank", sampleRate: this._outputRate, instruments: bankInstruments};

        if (drumKit !== null) {
            this._bank.bank.percussionDefault = this._addInstrument(drumKit, "drums");
        }

        return {bank: this._bank, samples: this._samples, warnings: this._warnings, warningsByInstrument: this._warningsByInstrument};
    }

    /** Converts a preset to an instrument and returns its index.  prefix makes the object names unique */
    _addInstrument(preset, prefix) {
        const firstWarning = this._warnings.length;
        const candidates = this._candidates(preset);
        const columns = this._columns(preset, candidates);
        const instrument = {name: `${prefix}_${identifier(preset.name)}`.replace(/_$/, ""), volume: 127, pan: 64, sounds: []};

        for (const column of columns) {
            // scaleTuning other than 100 changes the pitch per key differently from a keymap, so each key needs its own.
            // Every layer of a column must have the same key range for the binary search, so the whole column is split
            const perKey = column.layers.some(layer => layer.result.candidate.scaleTuning !== 100);
            const keyRanges = !perKey ? [column.keys] :
                [...Array(column.keys.hi - column.keys.lo + 1).keys()].map(i => ({lo: column.keys.lo + i, hi: column.keys.lo + i}));

            // sounds are sorted by key range, then velocity range, see lookupSound
            for (const keys of keyRanges) {
                for (const layer of column.layers) {
                    instrument.sounds.push(this._addSound(prefix, preset, keys, layer.velocities, layer.result));
                }
            }
        }

        if (this._warnings.length > firstWarning) {
            this._warningsByInstrument.set(instrument.name, this._warnings.slice(firstWarning));
        }

        this._bank.instruments.push(instrument);
        return this._bank.instruments.length - 1;
    }

    /** Returns the combined zones of a preset, see SoundFont 2.04 section 9.4 */
    _candidates(preset) {
        const candidates = [];
        const presetGlobal = preset.globalZone?.generators ?? new Map();

        for (const presetZone of preset.zones) {
            const instrument = this._sf2.instruments[presetZone.generators.get(Generator.instrument)];
            const instrumentGlobal = instrument.globalZone?.generators ?? new Map();
            const presetKeys = presetZone.keyRange ?? preset.globalZone?.keyRange ?? FullRange;
            const presetVelocities = presetZone.velRange ?? preset.globalZone?.velRange ?? FullRange;

            for (const instrumentZone of instrument.zones) {
                const keys = intersectRange(presetKeys, instrumentZone.keyRange ?? instrument.globalZone?.keyRange ?? FullRange);
                const velocities = intersectRange(presetVelocities, instrumentZone.velRange ?? instrument.globalZone?.velRange ?? FullRange);

                if (keys === null || velocities === null) {
                    continue;
                }

                const value = operator => {
                    const instrumentValue = instrumentZone.generators.get(operator) ?? instrumentGlobal.get(operator) ?? Defaults.get(operator) ?? 0;
                    const presetValue = InstrumentOnly.has(operator) ? 0 : (presetZone.generators.get(operator) ?? presetGlobal.get(operator) ?? 0);
                    const range = Ranges.get(operator);
                    return range ? clamp(instrumentValue + presetValue, range) : instrumentValue + presetValue;
                };

                const candidate = this._candidate(preset, instrumentZone.generators.get(Generator.sampleID), keys, velocities, value);
                if (candidate !== null) {
                    candidates.push(candidate);
                }
            }
        }

        return candidates;
    }

    _candidate(preset, sampleIndex, keys, velocities, value) {
        const sample = this._sf2.samples[sampleIndex];

        if (sample.sampleType & SampleType.rom) {
            this._warnings.push(`${preset.name}: sample ${sample.name} is stored in ROM and is ignored`);
            return null;
        }

        const start = sample.start + value(Generator.startAddrsOffset) + 32768 * value(Generator.startAddrsCoarseOffset);
        const end = sample.end + value(Generator.endAddrsOffset) + 32768 * value(Generator.endAddrsCoarseOffset);

        if (start < sample.start || end > sample.end || end - start < 2 || sample.sampleRate <= 0) {
            this._warnings.push(`${preset.name}: sample ${sample.name} has an invalid range or rate and is ignored`);
            return null;
        }

        let loop = null;
        const sampleMode = value(Generator.sampleModes) & 3;

        // mode 3 continues past the loop when the note is released, libultra can only loop until the sound stops
        if (sampleMode === 1 || sampleMode === 3) {
            loop = {
                start: sample.loopStart + value(Generator.startloopAddrsOffset) + 32768 * value(Generator.startloopAddrsCoarseOffset),
                end: sample.loopEnd + value(Generator.endloopAddrsOffset) + 32768 * value(Generator.endloopAddrsCoarseOffset)
            };

            if (loop.start < start || loop.end > end || loop.end - loop.start < 2) {
                this._warnings.push(`${preset.name}: sample ${sample.name} has an invalid loop and is played without looping`);
                loop = null;
            }
        }

        const rootOverride = value(Generator.overridingRootKey);
        const stereo = sample.sampleType & (SampleType.left | SampleType.right);

        const candidate = {
            id: this._nextCandidateId++,
            keys: keys,
            velocities: velocities,
            sampleIndex: sampleIndex,
            sample: sample,
            stereo: stereo,
            start: start,
            end: end,
            loop: loop,
            offsetsChanged: start !== sample.start || end !== sample.end || (loop !== null && (loop.start !== sample.loopStart || loop.end !== sample.loopEnd)),
            rootKey: rootOverride >= 0 ? rootOverride : (sample.originalPitch <= 127 ? sample.originalPitch : 60),
            tuneCents: value(Generator.coarseTune) * 100 + value(Generator.fineTune) + sample.pitchCorrection,
            scaleTuning: value(Generator.scaleTuning),
            attenuation: value(Generator.initialAttenuation),
            pan: value(Generator.pan),
            envelope: {
                delay: value(Generator.delayVolEnv),
                attack: value(Generator.attackVolEnv),
                hold: value(Generator.holdVolEnv),
                decay: value(Generator.decayVolEnv),
                sustain: value(Generator.sustainVolEnv),
                release: value(Generator.releaseVolEnv),
                keynumToHold: value(Generator.keynumToVolEnvHold),
                keynumToDecay: value(Generator.keynumToVolEnvDecay)
            }
        };

        // zones which play the same way, apart from their ranges, produce the same sounds and can be merged
        const {id, keys: _keys, velocities: _velocities, sample: _sample, ...playback} = candidate;
        candidate.signature = JSON.stringify(playback);

        return candidate;
    }

    /**
     * Divides the keyboard into columns at every candidate key boundary, and each column into velocity layers, each
     * playing a single (possibly stereo mixed) candidate.  Adjacent layers and columns with the same result are merged.
     * Returns [{keys, layers: [{velocities, result}]}] in key order, layers in velocity order.
     */
    _columns(preset, candidates) {
        const keyBounds = [...new Set(candidates.flatMap(c => [c.keys.lo, c.keys.hi + 1]))].sort((a, b) => a - b);
        const columns = [];
        const unpairedStereo = new Set();
        let maxLayers = 1;

        for (let k = 0; k + 1 < keyBounds.length; k++) {
            const keys = {lo: keyBounds[k], hi: keyBounds[k + 1] - 1};
            const inColumn = candidates.filter(c => c.keys.lo <= keys.lo && c.keys.hi >= keys.hi);
            const velBounds = [...new Set(inColumn.flatMap(c => [c.velocities.lo, c.velocities.hi + 1]))].sort((a, b) => a - b);
            const layers = [];

            for (let v = 0; v + 1 < velBounds.length; v++) {
                const velocities = {lo: velBounds[v], hi: velBounds[v + 1] - 1};
                const inCell = inColumn.filter(c => c.velocities.lo <= velocities.lo && c.velocities.hi >= velocities.hi);

                if (inCell.length === 0) {
                    continue;
                }

                const {result, layerCount} = this._reduceCell(inCell, unpairedStereo);
                maxLayers = Math.max(maxLayers, layerCount);

                const previous = layers[layers.length - 1];
                if (previous && previous.velocities.hi + 1 === velocities.lo && previous.result.key === result.key) {
                    previous.velocities = {lo: previous.velocities.lo, hi: velocities.hi};
                }
                else {
                    layers.push({velocities, result});
                }
            }

            if (layers.length === 0) {
                continue;
            }

            const previous = columns[columns.length - 1];
            if (previous && previous.keys.hi + 1 === keys.lo && Converter._sameLayers(previous.layers, layers)) {
                previous.keys = {lo: previous.keys.lo, hi: keys.hi};
            }
            else {
                columns.push({keys, layers});
            }
        }

        if (unpairedStereo.size > 0) {
            this._warnings.push(`${preset.name}: ${unpairedStereo.size} stereo sample(s) have no linked sample with the same rate, length and loop, and are played as separate layers`);
        }

        if (maxLayers > 1) {
            this._warnings.push(`${preset.name}: up to ${maxLayers} overlapping layers reduced to 1`);
        }

        return columns;
    }

    static _sameLayers(a, b) {
        return a.length === b.length && a.every((layer, i) => layer.velocities.lo === b[i].velocities.lo &&
            layer.velocities.hi === b[i].velocities.hi && layer.result.key === b[i].result.key);
    }

    /**
     * Reduces the candidates sounding in one key and velocity cell to a single result {candidate, linked, pan, key}.
     * Linked stereo samples are paired first, then the most prominent layer is kept, and the pan of all layers is
     * averaged.  layerCount is the number of layers after pairing stereo samples.  Stereo samples which cannot be paired
     * are added to unpairedStereo.
     */
    _reduceCell(inCell, unpairedStereo) {
        const layers = [];
        const paired = new Set();

        for (const candidate of inCell) {
            if (paired.has(candidate)) {
                continue;
            }

            if (candidate.stereo) {
                const partner = inCell.find(other => other !== candidate && !paired.has(other) && Converter._stereoPartners(candidate, other));

                if (partner) {
                    const left = candidate.stereo & SampleType.left ? candidate : partner;
                    const right = left === candidate ? partner : candidate;
                    paired.add(partner);
                    layers.push({candidate: left, linked: right, attenuation: Math.min(left.attenuation, right.attenuation), pan: (left.pan + right.pan) / 2});
                    continue;
                }

                unpairedStereo.add(candidate.sampleIndex);
            }

            layers.push({candidate: candidate, linked: null, attenuation: candidate.attenuation, pan: candidate.pan});
        }

        const area = c => (c.keys.hi - c.keys.lo + 1) * (c.velocities.hi - c.velocities.lo + 1);
        layers.sort((a, b) => (a.attenuation - b.attenuation) || (area(b.candidate) - area(a.candidate)) || (a.candidate.id - b.candidate.id));

        const chosen = layers[0];
        const pan = Math.round(layers.reduce((sum, layer) => sum + layer.pan, 0) / layers.length);

        return {
            result: {
                candidate: chosen.candidate,
                linked: chosen.linked,
                attenuation: chosen.attenuation,
                pan: pan,
                key: `${chosen.candidate.signature}:${chosen.linked?.signature ?? ""}:${pan}`
            },
            layerCount: layers.length
        };
    }

    /** Linked left and right samples can be mixed when they have the same rate, length and loop */
    static _stereoPartners(a, b) {
        const isPair = (a.stereo & SampleType.left && b.stereo & SampleType.right && a.sample.sampleLink === b.sampleIndex) ||
                       (a.stereo & SampleType.right && b.stereo & SampleType.left && b.sample.sampleLink === a.sampleIndex);

        const relativeLoop = c => c.loop === null ? null : `${c.loop.start - c.start}:${c.loop.end - c.start}`;

        return isPair && a.sample.sampleRate === b.sample.sampleRate && a.end - a.start === b.end - b.start &&
            relativeLoop(a) === relativeLoop(b);
    }

    _addSound(prefix, preset, keys, velocities, result) {
        const candidate = result.candidate;
        const nominalRate = Math.min(candidate.sample.sampleRate, this._maxSampleRate);
        const encodeRate = Converter._encodeRate(candidate, nominalRate);
        const index = this._bank.sounds.length;

        // the synthesizer plays a sample at the output rate when the pitch ratio is 1.0, see docs/n64_libultra_audio.md
        const rateCents = 1200 * Math.log2(encodeRate / this._outputRate);
        const middleKey = Math.floor((keys.lo + keys.hi) / 2);
        let keyBase;
        let cents;

        if (candidate.scaleTuning === 100) {
            cents = candidate.tuneCents + rateCents;
            keyBase = candidate.rootKey - Math.round(cents / 100);
        }
        else {
            // a single key: compute the pitch the SoundFont plays it at, and express it relative to that key
            cents = (keys.lo - candidate.rootKey) * candidate.scaleTuning + candidate.tuneCents + rateCents;
            keyBase = keys.lo - Math.round(cents / 100);
        }

        // keyBase is a u8, and the sequence players compute (key - keyBase) as an int, so it is not limited to MIDI keys
        if (keyBase < 0 || keyBase > 255) {
            const clamped = clamp(keyBase, [0, 255]);
            this._warnings.push(`${preset.name}: keys ${keys.lo}-${keys.hi} need a keyBase of ${keyBase}, which is clamped to ${clamped} and plays out of tune`);
            keyBase = clamped;
        }

        const keymap = {
            name: `${prefix}_k${index}`,
            velocityMin: velocities.lo,
            velocityMax: velocities.hi,
            keyMin: keys.lo,
            keyMax: keys.hi,
            keyBase: keyBase,
            detune: Math.round(cents - 100 * Math.round(cents / 100))
        };
        this._bank.keymaps.push(keymap);

        this._bank.sounds.push({
            name: `${prefix}_s${index}`,
            use: this._addSample(result, nominalRate, encodeRate),
            pan: Math.round(result.pan < 0 ? 64 + result.pan * 64 / 500 : 64 + result.pan * 63 / 500),
            // see AttenuationScale
            volume: Math.round(127 * Math.pow(10, -result.attenuation * AttenuationScale / 200)),
            envelope: this._addEnvelope(candidate.envelope, middleKey, this._releaseLimit(candidate, keymap, encodeRate)),
            keymap: this._bank.keymaps.length - 1
        });

        return index;
    }

    /**
     * Returns the longest release time, in microseconds, of a sound: maxReleaseTime (see DefaultMaxReleaseTime), and for
     * a one-shot sound the time its sample takes to play at its lowest key.  libultra holds a voice until its release
     * ends even after a one-shot sample has finished, while SoundFont players free it when the sample ends: a GeneralUser
     * crash cymbal has a release of 48.5 s but a sample of about 3 s.
     */
    _releaseLimit(candidate, keymap, encodeRate) {
        if (candidate.loop !== null) {
            return this._maxReleaseTime;
        }

        const points = (candidate.end - candidate.start) * encodeRate / candidate.sample.sampleRate;
        const ratio = Math.min(MaxPitchRatio, Math.pow(2, ((keymap.keyMin - keymap.keyBase) * 100 + keymap.detune) / 1200));
        const playingTime = Math.ceil(1e6 * points / (this._outputRate * ratio));

        return Math.min(this._maxReleaseTime, playingTime);
    }

    /**
     * Returns the index of the envelope for a candidate envelope played at a key, with its release limited to
     * releaseLimit microseconds, sharing identical envelopes
     */
    _addEnvelope(envelope, key, releaseLimit) {
        const hold = envelope.hold + envelope.keynumToHold * (60 - key);
        const decay = envelope.decay + envelope.keynumToDecay * (60 - key);
        const sustain = Math.min(envelope.sustain, MaxSustain);

        // the SoundFont decay time is the time for a 100 dB change, reaching the sustain level takes a fraction of it
        const converted = {
            attackTime: timecentsToMicroseconds(envelope.delay) + timecentsToMicroseconds(envelope.attack),
            attackVolume: 127,
            decayTime: timecentsToMicroseconds(hold) + Math.round(timecentsToMicroseconds(decay) * sustain / MaxSustain),
            decayVolume: sustain >= MaxSustain ? 0 : Math.round(127 * Math.pow(10, -sustain / 200)),
            releaseTime: Math.min(timecentsToMicroseconds(envelope.release), releaseLimit)
        };

        const envelopeKey = JSON.stringify(converted);
        if (!this._envelopeIndices.has(envelopeKey)) {
            this._envelopeIndices.set(envelopeKey, this._bank.envelopes.length);
            this._bank.envelopes.push({name: `env${this._bank.envelopes.length}`, ...converted});
        }

        return this._envelopeIndices.get(envelopeKey);
    }

    /**
     * Returns the rate a candidate's sample is encoded at, given the rate it is resampled to.  A resampled loop must
     * keep a whole number of points to stay seamless and in tune, so the rate is adjusted to give the nearest whole loop
     * length.  The result may be fractional, the keymaps are tuned for it (see Resampler).
     */
    static _encodeRate(candidate, nominalRate) {
        const sourceRate = candidate.sample.sampleRate;

        if (candidate.loop === null || nominalRate === sourceRate) {
            return nominalRate;
        }

        const loopLength = candidate.loop.end - candidate.loop.start;
        const resampledLength = Math.max(2, Math.round(loopLength * nominalRate / sourceRate));
        return sourceRate * resampledLength / loopLength;
    }

    /** Returns the virtual file name of the sample a result plays, adding it to the samples map */
    _addSample(result, nominalRate, encodeRate) {
        const candidate = result.candidate;
        const linked = result.linked;
        let name = `sf${candidate.sampleIndex}${linked ? `_${linked.sampleIndex}` : ""}_r${nominalRate}${candidate.loop ? "_loop" : ""}`;

        if (candidate.offsetsChanged) {
            const range = JSON.stringify([candidate.start, candidate.end, candidate.loop]);
            name += `_o${crypto.createHash("sha256").update(range).digest("hex").substring(0, 8)}`;
        }

        name += ".aifc";

        if (!this._samples.has(name)) {
            this._samples.set(name, {
                sample: candidate.sampleIndex,
                linkedSample: linked ? linked.sampleIndex : null,
                linkedStart: linked ? linked.start : null,
                start: candidate.start,
                end: candidate.end,
                loop: candidate.loop,
                sourceRate: candidate.sample.sampleRate,
                encodeRate: encodeRate
            });
        }

        return name;
    }
}

module.exports = {
    AttenuationScale: AttenuationScale,
    DefaultMaxReleaseTime: DefaultMaxReleaseTime,
    convert: convert,
    lookupSound: lookupSound
};
