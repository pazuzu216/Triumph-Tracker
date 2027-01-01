// Only the Brotli-compressed graphs, layout and tokenizer delta ship with the PWA.
// The offsets in the layout belong to these exact safetensors revisions.
const t5="https://huggingface.co/google-t5/t5-base/resolve/a9723ea7f1b39c1eae772870f3b547bf6ef7e6c1/";
const sources=[
    "https://huggingface.co/RoyalCities/Foundation-1/resolve/7b10fbbbc1be2f54cbc5540aab89ee383bc94e4a/Foundation-1.2-Samples.safetensors",
    t5+"model.safetensors"
];
const decoder=new TextDecoder();
const tokenizerSize=1389353;
async function digest(data){
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
}

// Adjacent tensors share one request. Offsets are bytes, with exclusive ends.
export function ranges(spans){
    const result=[];
    for(const [source,start,end,dest,expand] of [...spans].sort((a,b)=>a[1]-b[1])){
        let range=result.at(-1);
        if(!range||source!==range.source||start>range.end+131072){
            range={source,start,end,parts:[]};
            result.push(range);
        }
        range.end=Math.max(range.end,end);
        range.parts.push({start,end,dest,expand});
    }
    return result;
}

async function request(url,start,length,signal,progress){
    for(let attempt=0;attempt<3;attempt++){
        signal.throwIfAborted();
        const headers=start==null?{}:{Range:"bytes="+start+"-"+(start+length-1)};
        const timeout=AbortSignal.timeout(180000);
        try{
            const response=await fetch(url,{headers,signal:AbortSignal.any([signal,timeout]),credentials:"omit",cache:"no-store"});
            if(response.status!==(start==null?200:206)){
                await response.body?.cancel();
                throw Error("Hugging Face HTTP "+response.status+" / check range support");
            }
            const data=new Uint8Array(length),reader=response.body.getReader();
            let offset=0;
            try{
                while(true){
                    const {done,value}=await reader.read();
                    if(done)break;
                    if(offset+value.length>length)throw Error("Unexpected model data");
                    data.set(value,offset);offset+=value.length;
                    progress(offset);
                }
            }finally{await reader.cancel().catch(()=>{});}
            if(offset!==length)throw Error("Incomplete model data");
            return data;
        }catch(error){
            signal.throwIfAborted();
            if(attempt===2)throw Error("Hugging Face / "+error.message+" / resume or use Local package");
            await new Promise(resolve=>setTimeout(resolve,750*(attempt+1)));
        }
    }
}

export function copyWeights(output,range,data){
    for(const {start,end,dest,expand} of range.parts){
        const offset=start-range.start,size=end-start;
        if(expand){
            new Float32Array(output.buffer,dest,size/2).set(new Float16Array(data.buffer,offset,size/2));
        }else if(range.source===1){
            // The reference exporter loads T5 in half precision, then promotes it.
            const src=new Float32Array(data.buffer,offset,size/4);
            const dst=new Float32Array(output.buffer,dest,size/4);
            for(let i=0;i<src.length;i+=262144)dst.set(new Float16Array(src.subarray(i,i+262144)),i);
        }else output.set(data.subarray(offset,offset+size),dest);
    }
}

async function tokenizer(bytes,source,template,diff){
    if(await digest(bytes)!==source)throw Error("Unexpected T5 tokenizer");
    const base=JSON.parse(decoder.decode(bytes));
    const bits=new Float64Array(1),integer=new BigInt64Array(bits.buffer);
    const list=base.model.vocab.map(([word,score],idx)=>{
        bits[0]=score;
        integer[0]+=BigInt(diff[idx]);
        return '      [\n        '+JSON.stringify(word)+',\n        '+(bits[0]||'0.0')+'\n      ]';
    });
    return new Blob([template.replace("@CHARMAP@",()=>base.normalizer.precompiled_charsmap)
        .replace("@VOCAB@",()=>'[\n'+list.join(',\n')+'\n    ]')]);
}

export async function foundationDownload(signal){
    const url=new URL("./foundation.br.dat",import.meta.url);
    const [response,brotli]=await Promise.all([fetch(url,{signal}),import("brotli-dec-wasm").then(m=>m.default)]);
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(!response.ok||await digest(bytes)!=="25513f27caa41d955ffb2673593cc83cd06f991ea922287a941792733be44476")
        throw Error("Foundation setup missing or outdated / reload tracker");
    const pack=brotli.decompress(bytes);
    const first=pack.indexOf(10)+1,end=first+Number(decoder.decode(pack.subarray(0,first)));
    const {manifest,weights,template,source,lengths}=JSON.parse(decoder.decode(pack.subarray(first,end)));
    const diff=new Int8Array(pack.buffer,pack.byteOffset+end,32100);
    let at=end+diff.length;
    const graphs={};
    for(const [i,name] of ["cond.onnx","dec.onnx","dit.onnx"].entries()){
        graphs[name]=new Blob([pack.subarray(at,at+lengths[i])]);
        at+=lengths[i];
    }
    function size(f){
        if(graphs[f.name])return 0;
        if(f.name==="tokenizer.json")return tokenizerSize;
        return ranges(weights[f.name]).reduce((sum,r)=>sum+r.end-r.start,0);
    }
    async function download(f,progress){
        if(graphs[f.name])return graphs[f.name];
        if(f.name==="tokenizer.json"){
            const bytes=await request(t5+"tokenizer.json",null,tokenizerSize,signal,progress);
            return tokenizer(bytes,source,template,diff);
        }
        if(typeof Float16Array==="undefined")throw Error("Float16 support required / update browser or use Local package");
        const output=new Uint8Array(f.size);
        let done=0;
        for(const r of ranges(weights[f.name])){
            const data=await request(sources[r.source],r.start,r.end-r.start,signal,n=>progress(done+n));
            copyWeights(output,r,data);
            done+=data.length;
        }
        return new Blob([output]);
    }
    return {manifest,size,download};
}
