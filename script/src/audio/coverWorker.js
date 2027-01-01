import * as ort from "onnxruntime-web/webgpu";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

// Ghilda's HTDemucs ONNX uses Meta's external _spec / _ispec convention.
// 7.8 s stereo windows, 4096-point unitary FFT, padded by 1.5 hops.
// https://github.com/facebookresearch/demucs/blob/main/demucs/htdemucs.py
const size=343980,bins=2048,frames=336,plane=bins*frames;
const reverse=new Uint16Array(4096),cos=new Float32Array(bins),sin=new Float32Array(bins);
const hann=new Float32Array(4096);
for(let i=0;i<4096;i++){
    reverse[i]=(reverse[i>>1]>>1)|((i&1)<<11);
    hann[i]=(1-Math.cos(Math.PI*i/bins))/128;
    if(i<bins){cos[i]=Math.cos(Math.PI*i/bins);sin[i]=-Math.sin(Math.PI*i/bins)}
}
const re=new Float32Array(4096),im=new Float32Array(4096);
function fft(){
    for(let half=1;half<4096;half*=2){
        for(let base=0;base<4096;base+=half*2){
            for(let i=base,j=0;i<base+half;i++,j+=bins/half){
                const k=i+half,a=re[k]*cos[j]-im[k]*sin[j],b=im[k]*cos[j]+re[k]*sin[j];
                re[k]=re[i]-a;im[k]=im[i]-b;
                re[i]+=a;im[i]+=b;
            }
        }
    }
}

function spectrum(mix,mag){
    for(let c=0;c<2;c++)for(let t=0;t<frames;t++){
        const start=t*1024-1536;
        for(let i=0;i<4096;i++){
            const j=Math.abs(start+i);
            re[reverse[i]]=mix[c*size+(j<size?j:size*2-2-j)]*hann[i];
        }
        im.fill(0);
        fft();
        for(let i=0,j=2*c*plane+t;i<bins;i++,j+=frames){
            mag[j]=re[i];mag[j+plane]=im[i];
        }
    }
}

// Downmix before iSTFT (linear). Restore the conjugate half, zero the
// Nyquist bin and account for the two missing zero frames at each end.
function reconstruct(freq,time,s){
    const out=new Float32Array(size);
    for(let t=0;t<frames;t++){
        for(let i=0,j=4*s*plane+t;i<bins;i++,j+=frames){
            const a=(freq[j]+freq[j+2*plane])*.5,b=(freq[j+plane]+freq[j+3*plane])*.5;
            re[reverse[i]]=a;im[reverse[i]]=-b;
            if(i){re[reverse[4096-i]]=a;im[reverse[4096-i]]=b}
        }
        re[1]=im[1]=0;
        fft();
        const start=t*1024-1536;
        // Four overlapping periodic Hann windows have sum of squares 1.5.
        for(let i=Math.max(0,-start);i<Math.min(4096,size-start);i++)out[start+i]+=re[i]*hann[i]/1.5;
    }
    for(let i=0,j=2*s*size;i<size;i++,j++)out[i]+=(time[j]+time[j+size])*.5;
    return out;
}

async function split(channels,session){
    const n=channels[0].length,hop=Math.floor(size*.75);
    const count=1+Math.max(0,Math.ceil((n-size)/hop));
    const mix=new Float32Array(size*2),mag=new Float32Array(4*plane);
    const stems=Array.from({length:4},()=>new Float32Array(Math.ceil(n/2)));
    const weights=new Float32Array(stems[0].length);
    for(let part=0;part<count;part++){
        postMessage({status:`HTDemucs • Separating ${part+1}/${count}`});
        const first=part*hop,used=Math.min(size,n-first);
        mix.fill(0);
        for(let c=0;c<2;c++)mix.set((channels[c]||channels[0]).subarray(first,first+used),c*size);
        spectrum(mix,mag);
        const inputs={mix:new ort.Tensor("float32",mix,[1,2,size]),mag:new ort.Tensor("float32",mag,[1,4,bins,frames])};
        const {time,freq}=await session.run(inputs);
        for(let s=0;s<4;s++){
            const partData=reconstruct(freq.data,time.data,s);
            // Keep compact 22.05 kHz stems. Half-band filter then decimate,
            // crossfading away unreliable estimates at window edges.
            for(let i=first%2;i<used;i+=2){
                const j=(first+i)/2,w=Math.min(i+1,size-i,size-hop)/(size-hop);
                const v=.5*partData[i]+.293*(partData[i-1]+partData[i+1])-.043*(partData[i-3]+partData[i+3]);
                stems[s][j]+=w*(i<3||i>=size-3?partData[i]:v);
                if(!s)weights[j]+=w;
            }
        }
        time.dispose();freq.dispose();inputs.mix.dispose();inputs.mag.dispose();
    }
    for(const stem of stems)for(let i=0;i<stem.length;i++){
        stem[i]/=weights[i];
        if(!Number.isFinite(stem[i]))throw Error("Invalid stem data");
    }
    return stems;
}

self.onmessage=async({data:{channels,file}})=>{
    try{
        postMessage({status:"Opening HTDemucs • WebGPU"});
        ort.env.wasm.numThreads=1;
        ort.env.wasm.wasmPaths={wasm:new URL(wasm,self.location.href).href};
        const session=await ort.InferenceSession.create(new Uint8Array(await file.arrayBuffer()),{executionProviders:["webgpu"]});
        let stems;
        try{stems=await split(channels,session)}finally{await session.release()}
        const [drums,bass,other,vocals]=stems;
        postMessage({stems:{drums,bass,other,vocals}},stems.map(s=>s.buffer));
    }catch(err){postMessage({error:err.message||String(err)})}
};
