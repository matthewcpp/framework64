// Band limited resampling of 16 bit sample points with a Kaiser windowed sinc kernel, with support for loops.

const ZeroCrossings = 16; // zero crossings of the low pass sinc on each side of the kernel
const KaiserBeta = 8;
const CutoffScale = 0.95; // cutoff as a fraction of the lower of the two Nyquist frequencies
const TableResolution = 512; // kernel table entries per source sample point

// VADPCM frames hold 16 sample points
const FramePoints = 16;

const kernelTables = new Map();

/** Zeroth order modified Bessel function of the first kind, used by the Kaiser window */
function besselI0(x) {
    let sum = 1;
    let term = 1;

    for (let k = 1; k < 50; k++) {
        term *= (x / (2 * k)) * (x / (2 * k));
        sum += term;

        if (term < sum * 1e-12) {
            break;
        }
    }

    return sum;
}

/**
 * Returns the kernel for a cutoff (a fraction of the source Nyquist frequency), sampled every 1 / TableResolution
 * source points from 0 to its half width.  The kernel is symmetric.
 */
function kernelTable(cutoff) {
    if (kernelTables.has(cutoff)) {
        return kernelTables.get(cutoff);
    }

    const halfWidth = ZeroCrossings / cutoff;
    const values = new Float64Array(Math.ceil(halfWidth * TableResolution) + 2);
    const i0Beta = besselI0(KaiserBeta);

    for (let i = 0; i < values.length; i++) {
        const t = i / TableResolution;
        const u = t / halfWidth;

        if (u >= 1) {
            continue;
        }

        const x = Math.PI * cutoff * t;
        const sinc = t === 0 ? 1 : Math.sin(x) / x;
        values[i] = cutoff * sinc * besselI0(KaiserBeta * Math.sqrt(1 - u * u)) / i0Beta;
    }

    const table = {halfWidth: halfWidth, values: values};
    kernelTables.set(cutoff, table);
    return table;
}

/** Interpolates the source at a position, reading source points through value(i) */
function interpolate(table, position, value) {
    const first = Math.ceil(position - table.halfWidth);
    const last = Math.floor(position + table.halfWidth);
    let sum = 0;
    let weights = 0;

    for (let i = first; i <= last; i++) {
        const offset = Math.abs(i - position) * TableResolution;
        const index = Math.floor(offset);
        const fraction = offset - index;
        const weight = table.values[index] + (table.values[index + 1] - table.values[index]) * fraction;

        sum += weight * value(i);
        weights += weight;
    }

    // normalizing by the weights keeps a constant signal exactly constant
    return weights === 0 ? 0 : sum / weights;
}

function toInt16(value) {
    return Math.max(-32768, Math.min(32767, Math.round(value)));
}

/**
 * Resamples sample points by ratio (output rate / input rate) and returns {points: Int16Array, loop}.
 *
 * Without a loop the output has floor(length * ratio) points, and the source is silent outside its points.
 *
 * With a loop ({start, end}, end exclusive), ratio * (end - start) must be a whole number of points, so that the
 * output loop has an exact length (see Sf2Bank, which chooses the encode rate accordingly).  Output points from the
 * output loop start onwards are interpolated from the periodic extension of the source loop, so the output loop is
 * seamless.  The output stops one VADPCM frame after the frame containing the loop end: the rest of a looped sound is
 * never played.  The returned loop is the output loop.
 */
function resample(points, ratio, loop = null) {
    if (!(ratio > 0)) {
        throw new Error(`resample ratio must be positive, found: ${ratio}`);
    }

    if (loop === null) {
        return {points: resampleOneShot(points, ratio), loop: null};
    }

    const loopLength = loop.end - loop.start;
    const outputLoopLength = Math.round(loopLength * ratio);

    if (!(loop.start >= 0 && loop.end <= points.length && loopLength >= 2)) {
        throw new Error(`invalid loop ${loop.start}-${loop.end} for ${points.length} sample points`);
    }

    if (Math.abs(loopLength * ratio - outputLoopLength) > 1e-6) {
        throw new Error(`a loop of ${loopLength} points resampled by ${ratio} is not a whole number of points`);
    }

    return resampleLooped(points, ratio, loop, outputLoopLength);
}

function resampleOneShot(points, ratio) {
    const length = Math.max(1, Math.floor(points.length * ratio));
    const output = new Int16Array(length);

    if (ratio === 1) {
        for (let i = 0; i < length; i++) {
            output[i] = toInt16(points[i]);
        }
        return output;
    }

    const table = kernelTable(CutoffScale * Math.min(1, ratio));
    const value = i => (i >= 0 && i < points.length) ? points[i] : 0;

    for (let n = 0; n < length; n++) {
        output[n] = toInt16(interpolate(table, n / ratio, value));
    }

    return output;
}

function resampleLooped(points, ratio, loop, outputLoopLength) {
    const loopLength = loop.end - loop.start;
    const outputLoopStart = ratio === 1 ? loop.start : Math.ceil(loop.start * ratio - 1e-9);
    const outputLoopEnd = outputLoopStart + outputLoopLength;
    const length = Math.ceil(outputLoopEnd / FramePoints) * FramePoints + FramePoints;
    const output = new Int16Array(length);

    // the source loop repeated forever in both directions
    const periodic = i => points[loop.start + (((i - loop.start) % loopLength) + loopLength) % loopLength];
    // the source up to the loop end, which continues into the repeated loop
    const attack = i => i < 0 ? 0 : (i < loop.end ? points[i] : periodic(i));

    if (ratio === 1) {
        for (let n = 0; n < outputLoopEnd; n++) {
            output[n] = toInt16(n < loop.start ? points[n] : periodic(n));
        }
    }
    else {
        const table = kernelTable(CutoffScale * Math.min(1, ratio));

        for (let n = 0; n < outputLoopEnd; n++) {
            output[n] = toInt16(interpolate(table, n / ratio, n < outputLoopStart ? attack : periodic));
        }
    }

    // after the loop end the loop repeats, which gives the encoder the same context it has when the loop plays
    for (let n = outputLoopEnd; n < length; n++) {
        output[n] = output[n - outputLoopLength];
    }

    return {points: output, loop: {start: outputLoopStart, end: outputLoopEnd}};
}

module.exports = {
    resample: resample
};
