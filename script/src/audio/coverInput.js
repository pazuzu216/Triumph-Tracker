// Serveurperso/YuE2-GGUF, checked before using file offsets or compiling shaders.
// The checkpoints are user files. They are never part of the PWA cache.
const checkpoints={
    174266088:["htdemucs","e528a932a7d091e15938369135569884b62c2193fb11044c3d4a0d4c7b9221af"],
    902283712:["mert2","35a6032ec7e8123c02becdefc7bfe10a3adb33faa8a1951dc0af864b4494b8ef"],
    105629856:["sheetsage2","95d8fa8761753b4833782a52b68d5c0afa3bd3cfbc03d3dcbbf8ded0c13f611e"]
};

export async function coverModel(file){
    const expected=checkpoints[file.size];
    if(!expected)throw Error("Select MERT-v2-FullSong and SheetSage2 Q8_0 or htdemucs.onnx for High");
    if(!globalThis.crypto?.subtle)throw Error("Cover needs HTTPS or localhost");
    const bytes=await file.arrayBuffer();
    const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
    if(Array.from(hash,x=>x.toString(16).padStart(2,"0")).join("")!==expected[1])
        throw Error(file.name+" checksum failed. check the model download");
    if(expected[0]==="htdemucs")return {id:expected[0],file};
    const view=new DataView(bytes);
    let pos=0;
    function u32(){pos+=4;return view.getUint32(pos-4,true)}
    function u64(){pos+=8;return Number(view.getBigUint64(pos-8,true))}
    const decode=new TextDecoder();
    function string(){
        const n=u64(),s=decode.decode(new Uint8Array(bytes,pos,n));
        pos+=n;
        return s;
    }
    if(u32()!==0x46554747||u32()!==3)throw Error("Unsupported Cover GGUF");
    const n=u64(),m=u64(),meta={},tensors=new Map();
    for(let i=0;i<m;i++){
        const name=string(),type=u32();
        meta[name]=type===8?string():u32();
    }
    for(let i=0;i<n;i++){
        const name=string(),dims=Array.from({length:u32()},u64),type=u32(),offset=u64();
        const length=dims.reduce((a,b)=>a*b);
        tensors.set(name,{dims,type,offset,length});
    }
    const base=Math.ceil(pos/32)*32;
    function tensor(name){
        const t=tensors.get(name);
        if(!t)throw Error("Missing Cover tensor "+name);
        const {length,offset,type}=t;
        const data=type===8?new Uint8Array(bytes,base+offset,length/32*34):new Float32Array(bytes,base+offset,length);
        return {...t,data};
    }
    const id=expected[0];
    return {id,tensor,config:JSON.parse(meta[id+".config_json"]),tokens:id==="sheetsage2"?JSON.parse(meta[id+".tokenizer_json"]):null};
}

export async function decodeCover(file){
    const context=new OfflineAudioContext(2,1,44100);
    let audio;
    try{audio=await context.decodeAudioData(await file.arrayBuffer())}
    catch{throw Error("Cannot decode audio. Try WAV, MP3, FLAC or browser-supported M4A")}
    // Keep stereo for source separation. MERT takes the original mix at 24 kHz.
    const down=new OfflineAudioContext(1,Math.round(audio.duration*24000),24000);
    const source=down.createBufferSource();
    source.buffer=audio;
    source.connect(down.destination);
    source.start();
    const mono=(await down.startRendering()).getChannelData(0);
    if(mono.length<1025)throw Error("Audio too short");
    return {mono,audio,name:file.name,duration:audio.duration};
}

// MERT-v2-FullSong frontend, following yue2.cpp/src/mert.h (MIT).
// Precompute the bit reversal and twiddles for a 2048-point radix-2 FFT.
const reverse=new Uint16Array(2048),cos=new Float32Array(1024),sin=new Float32Array(1024);
for(let i=0;i<2048;i++){
    reverse[i]=(reverse[i>>1]>>1)|((i&1)<<10);
    if(i<1024){cos[i]=Math.cos(Math.PI*i/1024);sin[i]=-Math.sin(Math.PI*i/1024)}
}
function powerSpectrum(real,imag){
    for(let half=1;half<2048;half*=2){
        for(let base=0;base<2048;base+=half*2){
            for(let i=base,j=0;i<base+half;i++,j+=1024/half){
                const k=i+half,a=real[k]*cos[j]-imag[k]*sin[j],b=imag[k]*cos[j]+real[k]*sin[j];
                real[k]=real[i]-a;imag[k]=imag[i]-b;
                real[i]+=a;imag[i]+=b;
            }
        }
    }
    for(let i=0;i<=1024;i++)real[i]=real[i]**2+imag[i]**2;
}

// Reuse the same transform for short, isolated attacks. Pad with
// silence here so the following note cannot influence the spectrum.
export function attackSpectrum(data,start,length){
    const real=new Float32Array(2048);
    const n=Math.min(2048,length);
    for(let i=0;i<n;i++)real[reverse[i]]=data[start+i]*(1-Math.cos(2*Math.PI*i/n));
    powerSpectrum(real,new Float32Array(2048));
    return real.subarray(0,1025);
}

// The silence after the clip participates in global response normalization.
export async function melWindow(pcm,model,signal){
    const table=name=>model.tensor("feature_extractor."+name).data;
    const win=table("spectrogram.window"),fb=table("mel_scale.fb"),mean=table("mel_mean"),std=table("mel_std");
    const lo=new Uint16Array(128).fill(1025),hi=new Uint16Array(128);
    for(let i=0;i<fb.length;i++)if(fb[i]){
        const k=i%128;
        lo[k]=Math.min(lo[k],i>>7);hi[k]=(i>>7)+1;
    }
    const mel=new Float32Array(30000*128),real=new Float32Array(2048),imag=new Float32Array(2048);
    for(let frame=0;frame<30000;frame++){
        const start=frame*240-1024;
        if(start<pcm.length){
            if(frame%512===0){
                signal?.throwIfAborted();
                await new Promise(resolve=>setTimeout(resolve,0));
            }
            for(let i=0;i<2048;i++){
                const j=Math.abs(start+i),p=j<7200000?j:14399998-j;
                real[reverse[i]]=(p<pcm.length?pcm[p]:0)*win[i];
            }
            imag.fill(0);
            powerSpectrum(real,imag);
        }else if(start-240>=pcm.length){
            mel.copyWithin(frame*128,(frame-1)*128,frame*128);
            continue;
        }else real.fill(0);
        for(let k=0;k<128;k++){
            let power=0;
            for(let b=lo[k];b<hi[k];b++)power+=real[b]*fb[b*128+k];
            mel[frame*128+k]=(10*Math.log10(Math.max(1e-10,power))-mean[k])/Math.max(std[k],1e-5);
        }
    }
    return mel;
}
