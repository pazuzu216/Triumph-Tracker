import * as ort from "onnxruntime-web/webgpu";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import {Tokenizer} from "@huggingface/tokenizers";
import {diffuse} from "./foundationSampler.js";

ort.env.wasm.numThreads=1;
ort.env.wasm.wasmPaths={wasm:new URL(wasm,self.location.href).href};
const shapes={x:[1,64,44],t:[1],cross:[1,130,768],global_cond:[1,1536],
    z:[1,64,44],ids:[1,128],mask:[1,128],duration:[1]};
const status=status=>postMessage({status});

export async function graph(name,files,fn){
    status("Opening "+name);
    const externalData=files.filter(f=>f.name.startsWith(name+".")&&f.name.endsWith(".bin"))
        .map(f=>({path:f.name,data:f}));
    const model=files.find(f=>f.name===name+".onnx");
    const session=await ort.InferenceSession.create(await model.arrayBuffer(),{executionProviders:["webgpu"],externalData});
    try{
        return await fn(async inputs=>{
            const feeds={};
            let out;
            try{
                for(const [k,v] of Object.entries(inputs))
                    feeds[k]=new ort.Tensor(v instanceof BigInt64Array?"int64":"float32",v,shapes[k]);
                out=await session.run(feeds);
                return Object.fromEntries(Object.entries(out).map(([k,v])=>[k,v.data.slice()]));
            }finally{
                for(const v of [...Object.values(feeds),...Object.values(out||{})])v.dispose();
            }
        });
    }finally{await session.release();}
}

export async function generate(files,{text,seed,count}){
    const tokenizer=new Tokenizer(JSON.parse(await files.find(f=>f.name==="tokenizer.json").text()),{});
    const tokens=tokenizer.encode(text).ids;
    const end=tokens.indexOf(1);
    const seq=tokens.slice(0,end<0?127:Math.min(end,127)).concat(1);
    const ids=new BigInt64Array(128),mask=new BigInt64Array(128);
    ids.set(seq.map(BigInt));mask.fill(1n,0,seq.length);
    const cond=await graph("cond",files,run=>run({ids,mask,duration:Float32Array.of(2)}));
    const silent=new Float32Array(cond.cross.length);
    for(let i=0;i<count;i++){
        const current=(seed+i)>>>0;
        const z=await graph("dit",files,run=>diffuse(current,async(x,time,step)=>{
            status("Sample "+(i+1)+" / "+count+" • "+(step+1)+" / 75");
            const inputs={x,t:Float32Array.of(time),...cond};
            return [(await run(inputs)).v,(await run({...inputs,cross:silent})).v];
        }));
        const {audio}=await graph("dec",files,run=>run({z}));
        postMessage({audio,seed:current},[audio.buffer]);
    }
}
