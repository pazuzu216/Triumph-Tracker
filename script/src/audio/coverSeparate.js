// One worker per scan. Termination also interrupts an outstanding ONNX run
// and frees its WebGPU device, tensors and WASM heap before the next model.
export function separate(audio,{start,duration},model,report,signal){
    signal?.throwIfAborted();
    if(audio.sampleRate!==44100)throw Error("HTDemucs requires a 44.1 kHz recording");
    if(!navigator.gpu)throw Error("Cover High needs WebGPU");
    const first=Math.round(start*44100),last=Math.round((start+duration)*44100);
    const channels=Array.from({length:Math.min(2,audio.numberOfChannels)},(_,c)=>audio.getChannelData(c).slice(first,last));
    const worker=new Worker(new URL("./coverWorker.js",import.meta.url),{type:"module"});
    const abort=()=>worker.terminate();
    let cancel;
    return new Promise((resolve,reject)=>{
        cancel=()=>reject(signal.reason);
        signal?.addEventListener("abort",cancel,{once:true});
        worker.onerror=e=>reject(Error(e.message||"Cannot start HTDemucs"));
        worker.onmessage=({data})=>{
            if(data.error)reject(Error("HTDemucs • "+data.error+" • Try Standard"));
            else if(data.status)report(data.status);
            else resolve(data.stems);
        };
        worker.postMessage({channels,file:model.file},channels.map(c=>c.buffer));
    }).finally(()=>{
        signal?.removeEventListener("abort",cancel);
        abort();
    });
}
