// Runs inside the n64_libultra container (see vadpcm_loop_experiment.sh).
// Encodes synthetic AIFF files with loops using tabledesign and vadpcm_enc, and reports how the encoder handles loop
// points: alignment to 16 sample ADPCM frames, stretching of short loops, the -t and -l options, the loop count, and
// whether the decoded loop is seamless.  Used to design the SoundFont sample extraction (Phase 4 step 5).

const path = require("path");
const fs = require("fs");

const pipelineDir = process.argv[2];
const outputDir = process.argv[3];

const AiffWriter = require(path.join(pipelineDir, "n64_libultra", "AiffWriter"));
const AudioTools = require(path.join(pipelineDir, "n64_libultra", "AudioTools"));
const Aifc = require(path.join(pipelineDir, "n64_libultra", "Aifc"));

/** A signal with a period of `period` points, so a loop whose length is a multiple of the period is seamless */
function periodicSignal(length, period) {
    const points = [];
    for (let i = 0; i < length; i++) {
        const phase = 2 * Math.PI * i / period;
        points.push(Math.round(9000 * Math.sin(phase) + 3000 * Math.sin(3 * phase + 0.5)));
    }
    return points;
}

function decodeRaw(buffer, bigEndian) {
    const points = [];
    for (let i = 0; i + 1 < buffer.length; i += 2) {
        points.push(bigEndian ? buffer.readInt16BE(i) : buffer.readInt16LE(i));
    }
    return points;
}

function rms(values) {
    return values.length === 0 ? 0 : Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);
}

const cases = [
    {name: "aligned", length: 4096, period: 64, loop: {start: 1024, end: 3072}},
    {name: "unaligned", length: 4096, period: 50, loop: {start: 1001, end: 2001}},
    {name: "short_100", length: 4096, period: 50, loop: {start: 1000, end: 1100}},
    {name: "short_100_l16", length: 4096, period: 50, loop: {start: 1000, end: 1100}, args: ["-l", "16"]},
    {name: "short_30_l16", length: 4096, period: 30, loop: {start: 1000, end: 1030}, args: ["-l", "16"]},
    {name: "aligned_truncate", length: 4096, period: 64, loop: {start: 1024, end: 3072}, args: ["-t"]},
    {name: "unaligned_truncate", length: 4096, period: 50, loop: {start: 1001, end: 2001}, args: ["-t"]},
    {name: "loop_to_end", length: 4000, period: 50, loop: {start: 1000, end: 4000}},
    {name: "no_loop", length: 4096, period: 64, loop: null}
];

async function runCase(testCase) {
    const base = path.join(outputDir, testCase.name);
    const source = periodicSignal(testCase.length, testCase.period);
    AiffWriter.writeFile(`${base}.aiff`, source, 32000, testCase.loop);

    await AudioTools.tableDesign(`${base}.aiff`, `${base}.table`);
    const args = [...(testCase.args ?? []), "-c", `${base}.table`, `${base}.aiff`, `${base}.aifc`];
    const encoderOutput = (await AudioTools.run(AudioTools.ToolPaths.vadpcmEnc, args)).toString().trim();

    const aifc = Aifc.load(`${base}.aifc`);
    const report = {
        case: testCase.name,
        args: (testCase.args ?? []).join(" "),
        sourceLoop: testCase.loop,
        encoderOutput: encoderOutput,
        encodedBytes: aifc.soundData.length,
        encodedFrames: aifc.soundData.length / 9,
        encodedPoints: aifc.soundData.length / 9 * 16,
        loops: aifc.loops.map(loop => ({start: loop.start, end: loop.end, length: loop.end - loop.start, count: loop.count >>> 0,
            state: [...Array(16).keys()].map(i => loop.state.readInt16BE(i * 2))}))
    };

    // vadpcm_dec writes raw 16 bit points to stdout, the byte order is detected by comparing with the source
    const raw = await AudioTools.run("vadpcm_dec", [`${base}.aifc`]);
    fs.writeFileSync(`${base}.raw`, raw);
    const candidates = [false, true].map(bigEndian => decodeRaw(raw, bigEndian));
    const errors = candidates.map(decoded => rms(decoded.slice(0, Math.min(decoded.length, source.length)).map((v, i) => v - source[i])));
    const decoded = candidates[errors[0] <= errors[1] ? 0 : 1];
    report.decodedPoints = decoded.length;
    report.decodedByteOrder = errors[0] <= errors[1] ? "little endian" : "big endian";
    report.rmsErrorVsSource = Math.round(Math.min(...errors));

    if (aifc.loops.length > 0) {
        const loop = aifc.loops[0];
        // the ideal continuation after the loop end is the source at the loop start, so compare the decoded points
        // around the encoded loop with the periodic source signal at the same phase
        const phaseError = (index) => decoded[index] - source[index % testCase.period + testCase.period * 10];
        report.loopPointErrors = {
            atLoopStart: [0, 1, 2].map(k => phaseError(loop.start + k)),
            beforeLoopEnd: [3, 2, 1].map(k => phaseError(loop.end - k)),
            // the seam: the last point of the loop followed by the first, against the source's consecutive points
            seam: {lastInLoop: decoded[loop.end - 1], firstInLoop: decoded[loop.start],
                   sourceLast: source[(loop.end - 1) % testCase.period + testCase.period * 10], sourceFirst: source[loop.start % testCase.period + testCase.period * 10]}
        };
        report.loopLengthIsPeriodMultiple = (loop.end - loop.start) % testCase.period === 0;
        report.decodedCoversLoopEnd = decoded.length >= loop.end;
    }

    return report;
}

async function main() {
    fs.mkdirSync(outputDir, {recursive: true});
    const reports = [];

    for (const testCase of cases) {
        try {
            reports.push(await runCase(testCase));
        }
        catch (error) {
            reports.push({case: testCase.name, error: error.message});
        }
    }

    const text = JSON.stringify(reports, null, 2);
    fs.writeFileSync(path.join(outputDir, "report.json"), text);
    console.log(text);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
