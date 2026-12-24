module.exports = {
    vertexSliceSize: 30,
    SizeOfVtx: 16, // size (in bytes) of a single vertex
    SizeOfGfx: 8, // size (in bytes) of a single entry in a display list

    // Output rate of the audio synthesizer, this must match NU_AU_OUTPUT_RATE used by NuSystem's nuAuInit.
    // Sound effects are encoded at this rate (the sound player plays them at a pitch of 1.0) and instrument bank keymaps
    // are tuned for it (the sequence players compute pitch only from the keymap).
    AudioOutputRate: 32000
}
