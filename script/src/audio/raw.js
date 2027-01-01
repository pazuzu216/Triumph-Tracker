// Signed 8-bit PCM. Keep the full negative endpoint (-128) reversible.
export function readRAWsample(file, sample) {
    sample.data = Array.from(new Int8Array(file.buffer), value => value / 128);
    sample.length = sample.data.length;
}

export function encodeRAWsample(sample) {
    if (!sample.length || sample.length !== sample.data.length) throw new Error("Invalid sample length");
    return Int8Array.from(sample.data, value => Math.max(-128, Math.min(127, Math.round(value * 128))));
}
