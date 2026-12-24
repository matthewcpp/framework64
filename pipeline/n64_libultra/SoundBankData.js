/**
 * Builds the JSON instrument bank description for a sound effect bank: a single instrument containing one sound per
 * sound effect, all sharing the same envelope and keymap.  The index of a sound in the instrument corresponds to the
 * sound number passed to nuAuSndPlayerPlay.
 * This is a port of sound_bank_data.js from framework64-audio-container.
 */
class SoundBankData {
    /** @param sampleRate sample rate of all sounds in the bank, libultra plays every sound in a bank at this rate */
    constructor(sampleRate = 44100) {
        this.data.bank.sampleRate = sampleRate;
    }

    data = {
        envelopes: [
            {
                name: "se_env",
                attackTime: 0,
                attackVolume: 127,
                decayTime: 4000000,
                decayVolume: 0,
                releaseTime: 200000
            }
        ],
        keymaps: [
            {
                name: "se_keymap0",
                detune: 0,
                keyBase: 75,
                keyMax: 63,
                keyMin: 63,
                velocityMax: 127,
                velocityMin: 0
            }
        ],
        sounds: [],
        instruments: [
            {
                name: "se_instrument",
                volume: 127,
                pan: 64,
                sounds: []
            }
        ],
        bank: {
            name: "se_bank",
            sampleRate: 44100,
            instruments: [
                {
                    instrument: 0,
                    program: 0
                }
            ]
        }
    };

    /** Adds a sound to the bank, aifcFile is the path of the compressed sample relative to the bank's sample directory */
    addSound(aifcFile) {
        this.data.instruments[0].sounds.push(this.data.sounds.length);
        this.data.sounds.push({
            name: `se_sound${this.data.sounds.length}`,
            use: aifcFile,
            pan: 64,
            volume: 127,
            envelope: 0,
            keymap: 0
        });
    }
}

module.exports = SoundBankData;
