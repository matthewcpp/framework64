const fs = require("fs");

const MetaEventStatus = 0xff;
const SysexEventStatus = 0xf0;
const SysexEscapeStatus = 0xf7;

/** A single event in a MIDI track.  For channel events, `data` contains the data bytes following the status byte. */
class MidiEvent {
    /** absolute time of the event in ticks */
    tick;
    status;
    /** meta event type, only valid when status is 0xff */
    metaType;
    data;

    constructor(tick, status, data, metaType = null) {
        this.tick = tick;
        this.status = status;
        this.data = data;
        this.metaType = metaType;
    }

    get isMeta() {
        return this.status === MetaEventStatus;
    }

    get isSysex() {
        return this.status === SysexEventStatus || this.status === SysexEscapeStatus;
    }

    get isChannelEvent() {
        return this.status < SysexEventStatus;
    }

    get channel() {
        return this.status & 0x0f;
    }

    get command() {
        return this.status & 0xf0;
    }

    /** Note on events with a velocity of zero are treated as note off events. */
    get isNoteOn() {
        return this.command === 0x90 && this.data[1] > 0;
    }

    get isProgramChange() {
        return this.command === 0xc0;
    }
}

class MidiFile {
    format;
    ticksPerQuarterNote;
    /** Array of tracks, each track is an array of MidiEvent */
    tracks = [];

    static load(path) {
        return MidiFile.parse(fs.readFileSync(path));
    }

    static parse(buffer) {
        if (buffer.toString("latin1", 0, 4) !== "MThd") {
            throw new Error("Not a MIDI file: missing MThd header");
        }

        const midiFile = new MidiFile();
        const headerSize = buffer.readUInt32BE(4);
        midiFile.format = buffer.readUInt16BE(8);
        const trackCount = buffer.readUInt16BE(10);
        midiFile.ticksPerQuarterNote = buffer.readUInt16BE(12);

        let offset = 8 + headerSize;
        for (let i = 0; i < trackCount; i++) {
            if (buffer.toString("latin1", offset, offset + 4) !== "MTrk") {
                throw new Error(`Expected MTrk chunk at offset ${offset}`);
            }

            const trackSize = buffer.readUInt32BE(offset + 4);
            const trackStart = offset + 8;
            midiFile.tracks.push(MidiFile._parseTrack(buffer, trackStart, trackStart + trackSize));
            offset = trackStart + trackSize;
        }

        return midiFile;
    }

    static _parseTrack(buffer, offset, end) {
        const events = [];
        let tick = 0;
        let runningStatus = 0;

        while (offset < end) {
            const delta = MidiFile._readVariableLength(buffer, offset);
            offset = delta.offset;
            tick += delta.value;

            let status = buffer[offset];
            if (status < 0x80) {
                // running status: the data byte is read again below as part of the event
                status = runningStatus;
            } else {
                offset += 1;
            }

            if (status === MetaEventStatus) {
                const metaType = buffer[offset];
                const length = MidiFile._readVariableLength(buffer, offset + 1);
                events.push(new MidiEvent(tick, status, buffer.subarray(length.offset, length.offset + length.value), metaType));
                offset = length.offset + length.value;
            }
            else if (status === SysexEventStatus || status === SysexEscapeStatus) {
                const length = MidiFile._readVariableLength(buffer, offset);
                events.push(new MidiEvent(tick, status, buffer.subarray(length.offset, length.offset + length.value)));
                offset = length.offset + length.value;
            }
            else if (status >= 0x80) {
                runningStatus = status;
                const command = status & 0xf0;
                const dataSize = (command === 0xc0 || command === 0xd0) ? 1 : 2;
                events.push(new MidiEvent(tick, status, buffer.subarray(offset, offset + dataSize)));
                offset += dataSize;
            }
            else {
                throw new Error(`Data byte without running status at offset ${offset}`);
            }
        }

        return events;
    }

    static _readVariableLength(buffer, offset) {
        let value = 0;
        let byte;

        do {
            byte = buffer[offset++];
            value = (value << 7) | (byte & 0x7f);
        } while (byte & 0x80);

        return {value: value, offset: offset};
    }
}

module.exports = {
    MidiEvent: MidiEvent,
    MidiFile: MidiFile
};
