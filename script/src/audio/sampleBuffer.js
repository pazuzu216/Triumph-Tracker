// Cache the normal and the shortened DMA transfer separately so an E9x
// retrigger need not copy a long repeat on every tick.
const sampleBuffers = new WeakMap();
const oneWordBuffers = new WeakMap();

// Paula can use different lengths for the first DMA transfer and the repeat.
// Web Audio has one loop range, so put the repeat after the complete attack.
export function sampleSource(context,sample,allowLoop=true,fullAttack=true,oneWordStart){
    const source=context.createBufferSource();
    const loop=sample.loop;
    const looping=allowLoop && loop.enabled && loop.length>2;
    source.buffer=getSampleBuffer(context,sample,looping && fullAttack,oneWordStart);
    if(looping){
        const start=oneWordStart!==undefined ? 2 :
            source.buffer.length>sample.data.length ? sample.data.length : loop.start;
        source.loop=true;
        source.loopStart=start/context.sampleRate;
        source.loopEnd=(start+loop.length)/context.sampleRate;
    }
    return source;
}

// Both the editor and Foundation audition the exact PCM at tracker periods.
export function previewSource(context,sample,rate,allowLoop=true,fullAttack=true){
    const source=sampleSource(context,sample,allowLoop,fullAttack);
    source.playbackRate.value=rate/context.sampleRate;
    const gain=context.createGain();
    gain.gain.value=sample.volume/64;
    source.connect(gain).connect(context.destination);
    return source;
}


export function markSampleDataChanged(sample) {
    sample.dataRevision = (sample.dataRevision || 0) + 1;
    sampleBuffers.delete(sample);
    oneWordBuffers.delete(sample);
}

export function getSampleBuffer(context, sample, fullAttack=true,oneWordStart) {
    const data = sample.data;
    const length = data.length;
    const loop=sample.loop;
    const oneWord=oneWordStart!==undefined;
    const extra=fullAttack && loop?.enabled && loop.length>2 &&
        (oneWord || (loop.start===0 && loop.length<length)) ? loop.length : 0;
    const loopStart=extra ? loop.start : 0;
    const revision = sample.dataRevision || 0;
    const buffers=oneWord ? oneWordBuffers : sampleBuffers;
    let contexts = buffers.get(sample);
    const cached = contexts && contexts.get(context);

    if (cached && cached.data === data && cached.length === length && cached.extra===extra &&
        cached.oneWordStart===oneWordStart && cached.loopStart===loopStart &&
        cached.revision === revision && cached.rate === context.sampleRate) {
        return cached.buffer;
    }

    // Empty samples still need a silent frame to cut off the previous note.
    const buffer = context.createBuffer(1, oneWord ? 2+extra : Math.max(1, length+extra), context.sampleRate);
    const channel = buffer.getChannelData(0);
    if (oneWord){
        // Out-of-range 9xx keeps two bytes at the old pointer, then
        // reloads the original repeat, even if it starts at byte zero.
        channel[0]=data[oneWordStart] || 0;
        channel[1]=data[oneWordStart+1] || 0;
        for(let i=0;i<extra;i++)channel[i+2]=data[loopStart+i];
    }else{
        channel.set(data);
        if(extra) channel.copyWithin(length,0,extra);
    }

    if (!contexts) {
        contexts = new WeakMap();
        buffers.set(sample, contexts);
    }
    contexts.set(context, {data, length, extra, oneWordStart,loopStart,revision, rate: context.sampleRate, buffer});
    return buffer;
}

// Prepare only one instrument per idle slot. A key pressed sooner still uses
// getSampleBuffer synchronously and the queued work becomes a cache hit.
export function prepareSamples(context, instruments, selected){
    let cancelled=false;
    const idle=window.requestIdleCallback ? fn=>window.requestIdleCallback(fn,{timeout:150}) :
        fn=>setTimeout(fn,16);
    const queue=instruments.slice(1,32).filter(i=>i?.sample?.length && i!==selected);
    function prepare(instrument){
        const sample=instrument?.sample;
        if (sample?.length && sample.data?.length) getSampleBuffer(context,sample);
    }
    function next(){
        if (cancelled || context.state==="closed") return;
        prepare(queue.shift());
        if (queue.length) idle(next);
    }
    prepare(selected);
    if (queue.length) idle(next);
    return ()=>{cancelled=true;};
}
