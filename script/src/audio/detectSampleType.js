import {ask} from "../ui/requester.js";
import {SETTINGS} from "../enum.js";
import {readRAWsample} from "./raw.js";
import {getSamplerate} from "./getSamplerate.js";
import {read8SVXsample} from "./8svx.js";
import {readAIFFsample} from "./aiff.js";

// Decode into a detached sample. Only the editor commits a successful import.
export async function decodeSample(file, sample, filename) {
    if (!file.length) throw new Error("Empty sample");
    const ext = filename.split(".").pop().toLowerCase();
    if (ext === "raw" || ext === "sample") return readRAWsample(file, sample);
    sample.info = getSamplerate(file, ext);
    sample.originalSampleRate = sample.info.sampleRate || 0;
    switch (sample.info.type) {
        case "FORM":
            return read8SVXsample(file, sample);
        case "AIFF":
            if (!SETTINGS.enableAIFFImport) throw new Error("AIFF disabled");
            return readAIFFsample(file, sample);
        case "WAVE_PCM":
        case "RIFF":
        case "MP3":
        case "FLAC":
        case "OGG":
        case "OPUS": {
            const context = new AudioContext({sampleRate: sample.info.sampleRate});
            try {
                const audio = await context.decodeAudioData(file.buffer.slice(0));
                sample.data = Array.from(audio.getChannelData(0));
                sample.length = audio.length;
            } finally {
                await context.close();
            }
            return;
        }
        default:
            if (/\.(iff|8svx|wav|mod|xm)$/i.test(filename) || /^mod\./i.test(filename))
                throw new Error("Invalid file header");
            if (!await ask("Sampler", "Import RAW", "Unknown format. Import as signed 8-bit RAW audio?")) return false;
            readRAWsample(file, sample);
    }
}
