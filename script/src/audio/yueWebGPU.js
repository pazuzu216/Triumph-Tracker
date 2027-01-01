import {makeTokenizer} from "./yueTokens.js";
// YuE2-3B Q8_0 symbolic planner. Native WebGPU, single-stream, one token per step.
// Architecture and prompt protocol from ServeurpersoCom/yue2.cpp (MIT).
const context=1024, vocab=151849;
const packed=String.raw`
// Read a GGML Q8_0 block: half scale followed by 32 signed bytes.
fn dotBlock(i:u32)->f32 {
    let block=rowIndex*(arrayLength(&x)/32u)+i;
    let a=block*17u/2u;
    var bits=w[a];
    let even=(block&1u)==0u;
    let d=select(unpack2x16float(bits).y,unpack2x16float(bits).x,even);
    var sum=0.;
    for(var j=0u;j<8u;j++){
        let next=w[a+j+1u];
        let q=select(next,(bits>>16u)|(next<<16u),even);
        let k=i*32u+j*4u;
        let v=vec4f(x[k],x[k+1u],x[k+2u],x[k+3u]);
        let ints=vec4i(vec4u(q)<<vec4u(24u,16u,8u,0u))>>vec4u(24u);
        sum+=dot(vec4f(ints),v);
        bits=next;
    }
    return sum*d;
}`;
const reduce=`
    scratch[t]=sum;
    workgroupBarrier();
    for(var k=32u;k>0u;k/=2u){
        if(t<k){scratch[t]+=scratch[t+k];}
        workgroupBarrier();
    }
    let total=scratch[0];
    workgroupBarrier();
`;
const kernels={
    mat:['u32 f32 +f32',`
        rowIndex=g;
        var sum=0.;
        for(var i=t;i<arrayLength(&x)/32u;i+=64u){sum+=dotBlock(i);}
        REDUCE
        if(t==0u){y[g]=total;}`,packed],
    norm:['f32 f32 +f32',`
        let n=arrayLength(&w);
        var sum=0.;
        for(var i=t;i<n;i+=64u){let v=x[g*n+i];sum+=v*v;}
        REDUCE
        let scale=inverseSqrt(total/f32(n)+0.000001);
        for(var i=t;i<n;i+=64u){y[g*n+i]=x[g*n+i]*scale*w[i];}`],
    rope:['u32 f32 +f32',`
        let angle=f32(w[0])*pow(1000000.,-f32(t)/64.);
        let i=g*128u+t;
        let j=i+w[0]*arrayLength(&x);
        y[j]=x[i]*cos(angle)-x[i+64u]*sin(angle);
        y[j+64u]=x[i]*sin(angle)+x[i+64u]*cos(angle);`],
    cache:['u32 f32 +f32',`
        let i=g*64u+t;
        y[w[0]*1024u+i]=x[i];`],
    attention:['u32 f32 +f32 f32 f32',`
        let head=(g/2u)*128u+t;
        let i=w[0]*2048u+g*128u+t;
        let q=vec2f(x[i],x[i+64u]);
        var value=vec2f(0.);
        var peak=-1e30f;
        var weight=0.;
        for(var s=0u;s<=w[0];s++){
            let j=s*1024u+head;
            var sum=dot(q,vec2f(a[j],a[j+64u]));
            REDUCE
            let score=total*0.08838834765;
            let high=max(score,peak);
            let decay=exp(peak-high);
            let p=exp(score-high);
            weight=weight*decay+p;
            value=value*decay+p*vec2f(b[j],b[j+64u]);
            peak=high;
        }
        y[g*128u+t]=value.x/weight;
        y[g*128u+t+64u]=value.y/weight;`],
    residual:['f32 +f32',`let i=g*64u+t;x[i]+=w[i];`],
    silu:['f32 +f32',`let i=g*64u+t;x[i]*=w[i]/(1.+exp(-w[i]));`]
};

async function pipelines(device){
    const result={};
    for(const [name,[types,body,helper=""]] of Object.entries(kernels)){
        const vars=types.split(" ").map((type,i)=>
            "@group(0) @binding("+i+") var<storage,"+(type.startsWith("+")?"read_write":"read")+"> "+ "wxyab"[i]+":array<"+type.replace("+","")+">;");
        const code=vars.join("\n")+"\nvar<workgroup> scratch:array<f32,64>;var<private> rowIndex:u32;\n"+helper+
            "\n@compute @workgroup_size(64) fn main(@builtin(local_invocation_index) t:u32,@builtin(workgroup_id) group:vec3u){let g=group.x;\n"+
            body.replace("REDUCE",reduce)+"\n}";
        const module=device.createShaderModule({code,label:name});
        result[name]=await device.createComputePipelineAsync({layout:"auto",compute:{module,entryPoint:"main"}});
    }
    return result;
}

// Only this specific model layout is supported. No tensor dimensions come from user input.
export async function loadPlanner(file,progress,signal){
    if(file.size!==3810232064) throw Error("Select YuE2-3B-Q8_0.gguf");
    const adapter=await navigator.gpu?.requestAdapter({powerPreference:"high-performance"});
    if(!adapter || adapter.info?.isFallbackAdapter) throw Error("WebGPU hardware unavailable / Load ABC");
    const device=await adapter.requestDevice();
    try{
        return await build(device,file,msg=>{signal?.throwIfAborted();progress(msg);});
    }catch(e){device.destroy();throw e;}
}

async function build(device,file,progress){
    const pipe=await pipelines(device);
    const meta=new DataView(await file.slice(0,5367296).arrayBuffer());
    let offset=0;
    function number(n=4){
        const value=n===4?meta.getUint32(offset,true):Number(meta.getBigUint64(offset,true));
        offset+=n;
        return value;
    }
    const decoder=new TextDecoder();
    function string(){
        const size=number(8);
        const value=decoder.decode(new Uint8Array(meta.buffer,offset,size));
        offset+=size;
        return value;
    }
    function read(type){
        if(type===8)return string();
        if(type===4)return number();
        if(type!==9 || number()!==8) throw Error("Unsupported GGUF metadata");
        const n=number(8);
        if(n>200000) throw Error("Invalid vocabulary");
        return Array.from({length:n},string);
    }
    if(number()!==0x46554747||number()!==3)throw Error("Invalid GGUF");
    const tensors=number(8),keys=number(8),data=new Map(),locations=new Map();
    for(let i=0;i<keys;i++)data.set(string(),read(number()));
    if(data.get("general.architecture")!=="yue2"||data.get("general.file_type")!=="Q8_0") throw Error("Expected YuE2 Q8_0");
    for(let i=0;i<tensors;i++){
        const name=string(),dims=number();
        offset+=dims*8+4;
        locations.set(name,number(8));
    }
    const base=Math.ceil(offset/32)*32;
    const get=(name,start,size)=>{
        const at=base+locations.get(name+".weight")+start;
        if(!Number.isSafeInteger(at)||at+size>file.size) throw Error("Missing tensor "+name);
        return file.slice(at,at+size).arrayBuffer();
    };
    const tokenizer=makeTokenizer(data.get("tokenizer.ggml.tokens"),data.get("tokenizer.ggml.merges"));
    const buffer=n=>device.createBuffer({size:n*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
    const hidden=buffer(2048),pos=buffer(1),normalized=buffer(2048),tmp=buffer(2048),query=buffer(2048),
        keysTmp=buffer(1024),values=buffer(1024),rotated=buffer(context*2048),attention=buffer(2048),
        gate=buffer(6144),up=buffer(6144);
    const ops=[],heads=[];
    const logits=device.createBuffer({size:vocab*4,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    function op(name,n,...buffers){
        const pipeline=pipe[name];
        const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))});
        ops.push(pass=>{pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(n);});
    }
    async function tensor(name,n,at=0){
        const bytes=await get(name,at,n);
        const out=buffer(n/4);
        device.queue.writeBuffer(out,0,bytes);
        return out;
    }
    let failure;
    device.lost.then(()=>failure="GPU disconnected");
    device.addEventListener("uncapturederror",e=>failure=e.error.message);
    for(let i=0;i<28;i++){
        progress("WebGPU / Layer "+(i+1)+" of 28");
        const prefix="model.layers."+i+".";
        const norm=async(name,x,y,n=2048,count=1)=>op("norm",count,await tensor(prefix+name,n*4),x,y);
        const mat=async(name,x,y)=>op("mat",y.size/4,await tensor(prefix+name,x.size*y.size*34/512),x,y);
        const k=buffer(context*1024),v=buffer(context*1024);
        await norm("input_layernorm",hidden,normalized);
        await mat("self_attn.q_proj",normalized,tmp);
        await norm("self_attn.q_norm",tmp,query,128,16);
        op("rope",16,pos,query,rotated);
        await mat("self_attn.k_proj",normalized,keysTmp);
        await norm("self_attn.k_norm",keysTmp,values,128,8);
        op("rope",8,pos,values,k);
        await mat("self_attn.v_proj",normalized,values);
        op("cache",16,pos,values,v);
        op("attention",16,pos,rotated,attention,k,v);
        await mat("self_attn.o_proj",attention,tmp);
        op("residual",32,tmp,hidden);
        await norm("post_attention_layernorm",hidden,normalized);
        await mat("mlp.gate_proj",normalized,gate);
        await mat("mlp.up_proj",normalized,up);
        op("silu",96,gate,up);
        await mat("mlp.down_proj",up,tmp);
        op("residual",32,tmp,hidden);
        if(failure) throw Error(failure);
    }
    const end=ops.length;
    op("norm",1,await tensor("model.norm",8192),hidden,normalized);
    for(let i=0;i<vocab;i+=49152){
        const n=Math.min(49152,vocab-i),out=buffer(n);
        op("mat",n,await tensor("lm_head",n*2176,i*2176),normalized,out);
        heads.push({out,i});
    }
    async function step(token,index,predict){
        if(failure) throw Error(failure);
        const emb=new DataView(await get("model.embed_tokens",token*2176,2176));
        const vector=new Float32Array(2048);
        for(let i=0;i<64;i++){
            const half=emb.getUint16(i*34,true),exp=(half>>10)&31;
            const scale=(half>>15?-1:1)*2**(exp?exp-25:-24)*((exp?1024:0)+(half&1023));
            for(let j=0;j<32;j++) vector[i*32+j]=scale*emb.getInt8(i*34+j+2);
        }
        device.queue.writeBuffer(hidden,0,vector);
        device.queue.writeBuffer(pos,0,new Uint32Array([index]));
        const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
        for(let i=0;i<(predict?ops.length:end);i++)ops[i](pass);
        pass.end();
        if(predict) for(const {out,i} of heads)encoder.copyBufferToBuffer(out,0,logits,i*4,out.size);
        device.queue.submit([encoder.finish()]);
        if(!predict) return;
        await logits.mapAsync(GPUMapMode.READ);
        const scores=new Float32Array(logits.getMappedRange()).slice();
        logits.unmap();
        return scores;
    }
    return {step,tokenizer,close:()=>device.destroy()};
}
