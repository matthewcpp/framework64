const { MidiFile } = require("./Midi");

const fs = require("fs");

const TempoMetaType = 0x51;
const PercussionChannel = 9;

// Order of simultaneous events in the output, matching MIDICVT -o.  Events of equal priority keep their source order.
const EventPriority = {
    tempo: 0,
    programChange: 1,
    pitchBend: 2,
    note: 3,
    other: 4
};

/**
 * Converts a type 0 or type 1 MIDI file to a type 0 file containing only the events used by the libultra sequence
 * players.  This replaces the MIDICVT tool and produces output identical to `MIDICVT -o -s`:
 *   - All tracks are merged into a single track.
 *   - Only channel events and tempo meta events are kept (-s).  A single end of track event is written one tick after
 *     the last event.
 *   - Note off events are converted to note on events with a velocity of zero.
 *   - Simultaneous events are ordered: tempo, program change, pitch bend, notes, other channel events (-o).
 *
 * Unlike MIDICVT, program changes on the percussion channel (MIDI channel 10) are removed unless
 * options.keepPercussionProgramChanges is set.  In General MIDI these select a drum kit, but the libultra sequence
 * players switch the channel to a melodic instrument.  The N64 General MIDI bank has a single drum kit, which the
 * players assign to channel 10 when the bank is set.
 *
 * Note: the reference files used to verify this did not contain channel pressure, polyphonic key pressure or sysex
 * events. Pressure events are ordered with "other" events, and sysex events are removed.
 */
class MidiType0 {
    static convertFile(sourcePath, destPath, options = {}) {
        fs.writeFileSync(destPath, MidiType0.convert(MidiFile.load(sourcePath), options));
    }

    /** Returns a Buffer containing the converted type 0 MIDI file */
    static convert(midiFile, options = {}) {
        const keepPercussionProgramChanges = options.keepPercussionProgramChanges ?? false;
        const events = [];
        let lastTick = 0;

        midiFile.tracks.forEach((track, trackIndex) => {
            track.forEach((event, eventIndex) => {
                lastTick = Math.max(lastTick, event.tick);

                const priority = MidiType0._priority(event);
                const isPercussionProgramChange = event.isChannelEvent && event.isProgramChange && event.channel === PercussionChannel;

                if (priority !== null && !(isPercussionProgramChange && !keepPercussionProgramChanges)) {
                    events.push({event: event, priority: priority, trackIndex: trackIndex, eventIndex: eventIndex});
                }
            });
        });

        events.sort((a, b) => (a.event.tick - b.event.tick) || (a.priority - b.priority) || (a.trackIndex - b.trackIndex) || (a.eventIndex - b.eventIndex));

        const track = new TrackWriter();
        for (const item of events) {
            const event = item.event;

            if (event.isMeta) {
                track.writeMeta(event.tick, event.metaType, event.data);
            }
            else if (event.command === 0x80) {
                track.writeChannelEvent(event.tick, 0x90 | event.channel, Buffer.from([event.data[0], 0]));
            }
            else {
                track.writeChannelEvent(event.tick, event.status, event.data);
            }
        }

        // end of track
        track.writeMeta(lastTick + 1, 0x2f, Buffer.alloc(0));

        const trackData = track.toBuffer();
        const header = Buffer.alloc(22);
        header.write("MThd", 0, "latin1");
        header.writeUInt32BE(6, 4);
        header.writeUInt16BE(0, 8); // format
        header.writeUInt16BE(1, 10); // track count
        header.writeUInt16BE(midiFile.ticksPerQuarterNote, 12);
        header.write("MTrk", 14, "latin1");
        header.writeUInt32BE(trackData.length, 18);

        return Buffer.concat([header, trackData]);
    }

    /** Returns the output ordering priority of an event, or null if the event is removed */
    static _priority(event) {
        if (event.isMeta) {
            return event.metaType === TempoMetaType ? EventPriority.tempo : null;
        }

        if (!event.isChannelEvent) {
            return null;
        }

        switch (event.command) {
            case 0xc0:
                return EventPriority.programChange;
            case 0xe0:
                return EventPriority.pitchBend;
            case 0x80:
            case 0x90:
                return EventPriority.note;
            default:
                return EventPriority.other;
        }
    }
}

class TrackWriter {
    _bytes = [];
    _tick = 0;
    _runningStatus = null;

    writeChannelEvent(tick, status, data) {
        this._writeDelta(tick);

        if (status !== this._runningStatus) {
            this._bytes.push(status);
            this._runningStatus = status;
        }

        this._bytes.push(...data);
    }

    writeMeta(tick, metaType, data) {
        this._writeDelta(tick);
        this._bytes.push(0xff, metaType);
        this._writeVariableLength(data.length);
        this._bytes.push(...data);
        this._runningStatus = null;
    }

    _writeDelta(tick) {
        this._writeVariableLength(tick - this._tick);
        this._tick = tick;
    }

    _writeVariableLength(value) {
        const bytes = [value & 0x7f];
        value >>>= 7;

        while (value > 0) {
            bytes.unshift((value & 0x7f) | 0x80);
            value >>>= 7;
        }

        this._bytes.push(...bytes);
    }

    toBuffer() {
        return Buffer.from(this._bytes);
    }
}

module.exports = MidiType0;
