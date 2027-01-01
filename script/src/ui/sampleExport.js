import {ask} from "./requester.js";
import {SAMPLETYPE} from "../enum.js";
import {encodeRIFFsample} from "../audio/riffWave.js";
import {encodeRAWsample} from "../audio/raw.js";
import {encode8SVXsample} from "../audio/8svx.js";

export async function sampleBlob(instrument, format) {
    const sample = instrument.sample;
    if (!sample.length) throw new Error("Empty sample slot");
    let file;
    if (format === SAMPLETYPE.RAW_8BIT) {
        if ((sample.loop.enabled || sample.finetune || sample.volume !== 64) &&
            !await ask("Export sample", "Export", "RAW saves only audio. Export without loop, volume and fine tuning?")) return;
        file = encodeRAWsample(sample);
    } else if (format === SAMPLETYPE.IFF_8SVX) {
        if (sample.finetune && !await ask("Export sample", "Export", "IFF does not store ProTracker fine tuning. Export anyway?")) return;
        file = encode8SVXsample(sample, instrument.name);
    } else {
        file = encodeRIFFsample(sample.data, format === SAMPLETYPE.RIFF_16BIT ? 16 : 8);
    }
    return new Blob([file.buffer], {type:"application/octet-stream"});
}
