import {encodeRAWsample} from "./raw.js";

export function read8SVXsample(file, sample) {
    const view = new DataView(file.buffer);
    const text = (start, length) => String.fromCharCode(...new Uint8Array(file.buffer, start, length));
    if (view.byteLength < 12 || text(0,4) !== "FORM" || text(8,4) !== "8SVX")
        throw new Error("Invalid 8SVX file");
    const end = view.getUint32(4) + 8;
    if (end > view.byteLength) throw new Error("Truncated IFF file");

    let header, body, name;
    for (let pos = 12; pos < end;) {
        if (pos + 8 > end) throw new Error("Incomplete IFF chunk");
        const tag = text(pos, 4);
        const size = view.getUint32(pos + 4);
        pos += 8;
        if (pos + size > end) throw new Error("Truncated IFF chunk");
        if (tag === "VHDR") {
            if (size < 20 || header) throw new Error("Invalid voice header");
            header = pos;
        }
        if (tag === "CHAN" && (size < 4 || view.getUint32(pos) === 6))
            throw new Error("Only mono 8SVX is supported");
        if (tag === "NAME") name = text(pos, Math.min(size, 22)).split("\0")[0];
        if (tag === "BODY") body = new Int8Array(file.buffer, pos, size);
        pos += size + (size & 1);
    }
    if (!header || !body?.length) throw new Error("Missing IFF header or audio");
    if (view.getUint8(header + 15)) throw new Error("Compressed 8SVX is unsupported");
    if (view.getUint8(header + 14) !== 1) throw new Error("Expected one octave in 8SVX");

    const start = view.getUint32(header);
    const length = view.getUint32(header + 4);
    if (start + length > body.length) throw new Error("Invalid 8SVX loop");
    if (name) sample.name = name;
    sample.volume = Math.min(64, Math.round(view.getUint32(header + 16) / 1024));
    sample.originalSampleRate = view.getUint16(header + 12);
    sample.data = Array.from(body, value => value / 128);
    sample.length = body.length;
    sample.loop = {enabled: length > 0, start: length ? start : 0, length, type: 1};
}

export function encode8SVXsample(sample, name = sample.name || "") {
    const pcm = encodeRAWsample(sample);
    const loop = sample.loop;
    const start = loop.enabled ? loop.start : pcm.length;
    const length = loop.enabled ? loop.length : 0;
    if (![start, length].every(Number.isInteger) || start < 0 || length < 0 ||
        (loop.enabled && !length) || start + length > pcm.length) throw new Error("Invalid sample loop");

    const title = Uint8Array.from(name.slice(0,22), c => c.charCodeAt(0));
    const padded = size => size + (size & 1);
    const bytes = new Uint8Array(12 + 28 + 8 + padded(title.length) + 8 + padded(pcm.length));
    const view = new DataView(bytes.buffer);
    function tag(pos, id, size) {
        bytes.set(Array.from(id, c => c.charCodeAt(0)), pos);
        if (size !== undefined) view.setUint32(pos + 4, size);
    }
    tag(0, "FORM", bytes.length - 8);
    tag(8, "8SVX");
    tag(12, "VHDR", 20);
    view.setUint32(20, start);
    view.setUint32(24, length);
    view.setUint16(32, Math.min(65535, sample.originalSampleRate || 8287));
    view.setUint8(34, 1);
    view.setUint32(36, sample.volume * 1024);
    tag(40, "NAME", title.length);
    bytes.set(title, 48);
    const offset = 48 + padded(title.length);
    tag(offset, "BODY", pcm.length);
    bytes.set(pcm, offset + 8);
    return bytes;
}
