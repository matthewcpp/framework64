/** Release time in microseconds applied when a sound is stopped, short enough to stop promptly without clicking */
const SoundReleaseTime = 20000;

/**
 * Builds the JSON instrument bank description for a sound effect bank: a single instrument containing one sound per
 * sound effect, all sharing the same keymap.  The index of a sound in the instrument corresponds to the sound number
 * passed to alSndpAllocate.
 * Each sound has its own envelope which holds full volume for the length of the sound, the sound player stops a sound
 * once its envelope's decay time has passed.
 * This is a port of sound_bank_data.js from framework64-audio-container.
 */
class SoundBankData {
    /**
     * @param sampleRate rate the sounds in the bank are encoded at, stored as the bank's sample rate.  The synthesizer
     * does not read it, playback speed is the output rate times the pitch.  The runtime only uses it as the encode rate
     * of a recorded music bank, to compute the pitch its tracks are played at.
     * @param options.legacyEnvelope set to true to share the envelope of framework64-audio-container between all
     * sounds instead, which fades every sound to silence over 4 seconds.  Only used to reproduce the legacy output.
     */
    constructor(sampleRate = 44100, options = {}) {
        this.data.bank.sampleRate = sampleRate;
        this._legacyEnvelope = options.legacyEnvelope ?? false;

        if (this._legacyEnvelope) {
            this.data.envelopes.push({
                name: "se_env",
                attackTime: 0,
                attackVolume: 127,
                decayTime: 4000000,
                decayVolume: 0,
                releaseTime: 200000
            });
        }
    }

    data = {
        envelopes: [],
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

    /**
     * Adds a sound to the bank, aifcFile is the path of the compressed sample relative to the bank's sample directory.
     * durationMicroseconds is the length of the sound when played at a pitch of 1.0, it is not used with legacyEnvelope.
     */
    addSound(aifcFile, durationMicroseconds) {
        const soundIndex = this.data.sounds.length;
        let envelope = 0;

        if (!this._legacyEnvelope) {
            // the ALEnvelope decay time is a s32, and the sound player treats a decay time of -1 as never stopping
            if (!Number.isInteger(durationMicroseconds) || durationMicroseconds < 0 || durationMicroseconds > 0x7fffffff) {
                throw new Error(`Sound ${aifcFile}: duration of ${durationMicroseconds} microseconds is not supported, sounds are limited to about 35 minutes`);
            }

            envelope = this.data.envelopes.length;
            this.data.envelopes.push({
                name: `se_env${soundIndex}`,
                attackTime: 0,
                attackVolume: 127,
                decayTime: durationMicroseconds,
                decayVolume: 127,
                releaseTime: SoundReleaseTime
            });
        }

        this.data.instruments[0].sounds.push(soundIndex);
        this.data.sounds.push({
            name: `se_sound${soundIndex}`,
            use: aifcFile,
            pan: 64,
            volume: 127,
            envelope: envelope,
            keymap: 0
        });
    }
}

SoundBankData.SoundReleaseTime = SoundReleaseTime;

module.exports = SoundBankData;
