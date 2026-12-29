const Util = require("./Util");

const path = require("path");

/** A music bank holds either MIDI sequences or recorded tracks, never both */
const Midi = "midi";
const Recorded = "recorded";

// file extensions, in lower case: extensions are compared case independently with fileExtension
const MidiFileTypes = new Set([".mid", ".midi"]);
const RecordedFileTypes = new Set([".ogg"]);

/** Returns the extension of a file in lower case, so that file types are detected the same way on every platform */
function fileExtension(file) {
    return path.extname(file).toLowerCase();
}

/**
 * Returns the type of the music bank in sourceDirectory: Midi or Recorded.  Throws if the directory holds both MIDI
 * files and recorded tracks, so that track numbers cannot differ between platforms, or if it holds neither.
 * Other files, such as .desktop_ogg alternatives for MIDI files, are ignored.
 */
function detect(sourceDirectory, name) {
    const files = Util.sortedDirectoryListing(sourceDirectory);
    const midiFiles = files.filter(file => MidiFileTypes.has(fileExtension(file)));
    const recordedFiles = files.filter(file => RecordedFileTypes.has(fileExtension(file)));

    if (midiFiles.length > 0 && recordedFiles.length > 0) {
        throw new Error(`Music bank ${name}: a music bank holds either MIDI files or recorded tracks, ${sourceDirectory} contains both (${midiFiles[0]}, ${recordedFiles[0]})`);
    }

    if (midiFiles.length > 0) {
        return Midi;
    }

    if (recordedFiles.length > 0) {
        return Recorded;
    }

    throw new Error(`Music bank ${name}: no MIDI files (.mid, .midi) or recorded tracks (.ogg) found in ${sourceDirectory}`);
}

module.exports = {
    Midi: Midi,
    Recorded: Recorded,
    MidiFileTypes: MidiFileTypes,
    RecordedFileTypes: RecordedFileTypes,
    fileExtension: fileExtension,
    detect: detect
};
