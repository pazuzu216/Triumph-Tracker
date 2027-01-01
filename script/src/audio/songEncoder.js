import {AudioSample,AudioSampleSource,BufferTarget,FlacOutputFormat,Mp3OutputFormat,
    Mp4OutputFormat,Output} from "mediabunny";
import {pcm16} from "../lib/audioBufferToWav.js";

// This module lives in the disposable render frame. Use the same local
// software encoders on every platform, including browsers without WebCodecs.
export async function encodeSong(format,channels,sampleRate,progress){
    let container,config,mime;
    switch (format){
        case "flac":
            (await import("@mediabunny/flac-encoder")).registerFlacEncoder();
            container=new FlacOutputFormat();
            config={codec:"flac"};
            mime="audio/flac";
            break;
        case "mp3":
            (await import("@mediabunny/mp3-encoder")).registerMp3Encoder();
            container=new Mp3OutputFormat();
            config={codec:"mp3",bitrate:192000};
            mime="audio/mpeg";
            break;
        case "m4a":
            (await import("@mediabunny/aac-encoder")).registerAacEncoder();
            container=new Mp4OutputFormat();
            config={codec:"aac",bitrate:192000};
            mime="audio/mp4";
            break;
        default: throw new Error("Unknown audio format");
    }
    const target=new BufferTarget();
    const output=new Output({format:container,target});
    const source=new AudioSampleSource(config);
    output.addAudioTrack(source);
    await output.start();
    const [left,right]=channels;
    const block=16384;
    let last=-1;
    for (let start=0;start<left.length;start+=block){
        const length=Math.min(block,left.length-start);
        const data=new Int16Array(length*2);
        for (let i=0;i<length;i++){
            data[2*i]=pcm16(left[start+i]);
            data[2*i+1]=pcm16(right[start+i]);
        }
        const sample=new AudioSample({data,format:"s16",sampleRate,numberOfChannels:2,timestamp:start/sampleRate});
        try {await source.add(sample);}
        finally {sample.close();}
        const percent=Math.floor((start+length)*100/left.length);
        if (last!==percent) progress("Encoding "+format.toUpperCase()+" ... "+percent+"%");
        last=percent;
    }
    await output.finalize();
    return new Blob([target.buffer],{type:mime});
}
