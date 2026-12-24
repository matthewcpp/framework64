// Verifies the windowed sinc resampler used for SoundFont samples, including seamless loops.

const Resampler = require("../../n64_libultra/Resampler");

const { test } = require("node:test");
const assert = require("node:assert");

function sine(length, period, amplitude = 12000, phase = 0) {
    return Float64Array.from({length: length}, (_, i) => amplitude * Math.sin(2 * Math.PI * i / period + phase));
}

/** Largest difference between the points and a function of their index, ignoring `margin` points at each end */
function maxError(points, expected, margin = 0, end = points.length) {
    let error = 0;
    for (let i = margin; i < end - margin; i++) {
        error = Math.max(error, Math.abs(points[i] - expected(i)));
    }
    return error;
}

test("a sine is resampled from 44100 to 32000 Hz to within a few points of the ideal sine", () => {
    const source = sine(44100, 44.1); // 1 kHz
    const {points, loop} = Resampler.resample(source, 32000 / 44100);

    assert.strictEqual(points.length, 32000);
    assert.strictEqual(loop, null);
    // the kernel extends 16 zero crossings, the edges are affected by the silence outside the source
    assert.ok(maxError(points, i => 12000 * Math.sin(2 * Math.PI * i / 32), 100) <= 2);
});

test("frequencies above the output Nyquist frequency are removed", () => {
    const {points} = Resampler.resample(sine(44100, 44100 / 20000), 32000 / 44100);
    assert.ok(maxError(points, () => 0, 100) <= 2);
});

test("a ratio of 1 without a loop returns the points unchanged", () => {
    const source = [0, 100, -100, 32767, -32768, 5];
    assert.deepStrictEqual(Resampler.resample(source, 1).points, Int16Array.from(source));
});

test("points are rounded and clipped to 16 bits", () => {
    assert.deepStrictEqual(Resampler.resample([40000, -40000, 1.6, -1.6], 1).points, Int16Array.from([32767, -32768, 2, -2]));
});

test("a resampled loop has an exact length, is exactly periodic and continues the source", () => {
    // 1000 loop points at a ratio of 726 / 1000 give a loop of 726 points
    const source = Float64Array.from({length: 5000}, (_, i) => 12000 * Math.sin(2 * Math.PI * i / 50) + 3000 * Math.sin(2 * Math.PI * i / 250));
    const ratio = 726 / 1000;
    const {points, loop} = Resampler.resample(source, ratio, {start: 2000, end: 3000});

    assert.deepStrictEqual(loop, {start: Math.ceil(2000 * ratio), end: Math.ceil(2000 * ratio) + 726});
    // the output stops one 16 point frame after the frame containing the loop end
    assert.strictEqual(points.length, Math.ceil(loop.end / 16) * 16 + 16);

    for (let i = loop.start; i + 726 < points.length; i++) {
        assert.strictEqual(points[i + 726], points[i], `point ${i}`);
    }

    const expected = i => 12000 * Math.sin(2 * Math.PI * (i / ratio) / 50) + 3000 * Math.sin(2 * Math.PI * (i / ratio) / 250);
    assert.ok(maxError(points, expected, 100, loop.end) <= 2);
    // the seam: the point after the loop end is the loop start, which continues the signal
    assert.ok(Math.abs(points[loop.start] - expected(loop.end)) <= 2);
});

test("a loop with a ratio of 1 is copied and truncated after the frame containing its end", () => {
    const source = Array.from({length: 100}, (_, i) => i);
    const {points, loop} = Resampler.resample(source, 1, {start: 10, end: 40});

    assert.deepStrictEqual(loop, {start: 10, end: 40});
    assert.strictEqual(points.length, 64);
    assert.deepStrictEqual([...points.subarray(0, 40)], source.slice(0, 40));
    // after the loop end the loop repeats
    assert.deepStrictEqual([...points.subarray(40, 46)], [10, 11, 12, 13, 14, 15]);
});

test("short loops and fractional rates are seamless", () => {
    // a 30 point loop of a 15 point period, resampled to 22 points (a rate of 22 / 30 of the source)
    const source = sine(2000, 15);
    const {points, loop} = Resampler.resample(source, 22 / 30, {start: 1000, end: 1030});

    assert.strictEqual(loop.end - loop.start, 22);
    for (let i = loop.start; i + 22 < points.length; i++) {
        assert.strictEqual(points[i + 22], points[i]);
    }
    assert.ok(maxError(points, i => 12000 * Math.sin(2 * Math.PI * (i * 30 / 22) / 15), 100, loop.end) <= 2);
    assert.ok(Math.abs(points[loop.start] - 12000 * Math.sin(2 * Math.PI * (loop.end * 30 / 22) / 15)) <= 4);
});

test("invalid loops and ratios fail", () => {
    assert.throws(() => Resampler.resample([1, 2, 3], 0), /ratio must be positive/);
    assert.throws(() => Resampler.resample([1, 2, 3], 1, {start: 2, end: 10}), /invalid loop/);
    assert.throws(() => Resampler.resample(sine(100, 10), 0.73, {start: 10, end: 50}), /not a whole number of points/);
});
