// WebGPU compute primitives for the fixed MERT + SheetSage2 Q8_0 checkpoints.
// Activations and accumulators are f32. Upload weights by layer so we never
// have to keep a dequantized copy of the whole encoder in graphics memory.
const ceil=Math.ceil;
const gelu=`
fn gelu(x:f32)->f32{
    let z=abs(x)*0.70710678118;
    let t=1./(1.+0.3275911*z);
    let poly=(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t;
    return x*0.5*(1.+sign(x)*(1.-poly*exp(-z*z)));
}`;

// One 128-lane workgroup per row. All lanes need the result before reusing scratch.
export function reduce(value,result,op="+"){
    return `
    scratch[t]=${value};
    workgroupBarrier();
    for(var stride=64u;stride>0u;stride/=2u){
        if(t<stride){scratch[t]=${op==="+"?"scratch[t]+scratch[t+stride]":"max(scratch[t],scratch[t+stride])"};}
        workgroupBarrier();
    }
    let ${result}=scratch[0];
    workgroupBarrier();`;
}

export function gpuOps(device,signal){
    const pipelines=new Map(),live=new Set();
    let error,encoder,pass,record;
    device.addEventListener("uncapturederror",e=>{error=e.error});
    device.lost.then(info=>{error=Error("Cover GPU stopped. "+info.message)});
    function check(){
        signal?.throwIfAborted();
        if(error)throw error;
    }
    function alloc(n,data){
        const buf=device.createBuffer({size:n*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
        live.add(buf);
        if(data)device.queue.writeBuffer(buf,0,data);
        return buf;
    }
    function start(){
        check();
        encoder=device.createCommandEncoder();
        pass=encoder.beginComputePass();
    }
    function submit(){
        pass.end();device.queue.submit([encoder.finish()]);
    }
    async function finish(keep=[]){
        submit();
        await device.queue.onSubmittedWorkDone();
        check();
        for(const b of live)if(!keep.includes(b)){
            b.destroy();live.delete(b);
        }
    }
    function program(name,args,body,groups,layout="128",extra=""){
        const decl=Object.keys(args).map((key,i)=>{
            const id=key.replace("+","");
            const type=id.startsWith("uint")?"u32":id.startsWith("vec")?"vec4f":"f32";
            return `@group(0) @binding(${i}) var<storage,${key.startsWith("+")?"read_write":"read"}> ${id}:array<${type}>;`;
        }).join("\n");
        let pipe=pipelines.get(name);
        if(!pipe){
            const code=`${decl}
            ${extra}
            @compute @workgroup_size(${layout})
            fn main(@builtin(local_invocation_index) t:u32,@builtin(workgroup_id) g:vec3u,
                @builtin(global_invocation_id) gid:vec3u,@builtin(local_invocation_id) lid:vec3u){
                let i=gid.x+gid.y*65536u;
                ${body}
            }`;
            const module=device.createShaderModule({label:name,code});
            pipe=device.createComputePipeline({label:name,layout:"auto",compute:{module,entryPoint:"main"}});
            pipelines.set(name,pipe);
        }
        const entries=Object.values(args).map((buffer,binding)=>({binding,resource:{buffer}}));
        const bind=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries});
        const run=()=>{
            pass.setPipeline(pipe);
            pass.setBindGroup(0,bind);
            pass.dispatchWorkgroups(...groups);
        };
        if(record)record.push(run);
        else run();
    }
    function capture(f){
        const list=record=[];
        f();
        record=null;
        return ()=>{for(const run of list)run()};
    }
    function each(name,n,args,body,extra=""){
        program(name,args,`if(i<${n}u){${body}}`,[Math.min(512,ceil(n/128)),ceil(n/65536)],"128",extra);
    }
    function weight(model,name){
        const {data,type,length}=model.tensor(name);
        if(type===0)return alloc(length,data);
        const y=alloc(length),uintW=alloc(data.byteLength/4,data);
        each("Q8 "+length,length/4,{uintW,"+vecY":y},`
            let block=i/8u;
            let base=block*17u/2u;
            let a=base+i%8u;
            let scales=unpack2x16float(uintW[base]);
            let even=(block&1u)==0u;
            let bits=select(uintW[a+1u],(uintW[a]>>16u)|(uintW[a+1u]<<16u),even);
            let q=vec4i(vec4u(bits)<<vec4u(24u,16u,8u,0u))>>vec4u(24u);
            vecY[i]=vec4f(q)*select(scales.y,scales.x,even);`);
        return y;
    }
    function norm(model,name,x,y,rows,channels,eps=1e-5,activation=false,skip=null){
        const w=weight(model,name+".weight"),b=weight(model,name+".bias");
        const read=skip?"(x[j]+skip[j])":"x[j]";
        const loop=code=>`for(var j=g.x*${channels}u+t;j<(g.x+1u)*${channels}u;j+=128u){${code}}`;
        program("LN "+[channels,eps,activation,!!skip],{x,w,b,...(skip?{skip}:{}),"+y":y},`
            var sum=0.;
            ${loop(`sum+=${read};`)}
            ${reduce("sum","total")}
            let mu=total/${channels}.;
            sum=0.;
            ${loop(`let d=${read}-mu;sum+=d*d;`)}
            ${reduce("sum","varianceSum")}
            let scale=inverseSqrt(varianceSum/${channels}.+${eps});
            ${loop(`let k=j%${channels}u;let a=(${read}-mu)*scale*w[k]+b[k];y[j]=${activation?"gelu(a)":"a"};`)}
        `,[rows],"128",gelu+"\nvar<workgroup> scratch:array<f32,128>;");
    }

    // C = A B^T. A 16x16 workgroup accumulates 64x64 outputs across
    // tiles of 16 inputs. Attention uses the same kernel with per-head
    // strides and 256 queries per batch, keeping scores under 128 MiB.
    function mat(x,w,y,m,n,k,{bias,activation=false,add=0,mode="",uintOffset}={}){
        const score=mode==="score",values=mode==="values";
        const xStart=score?"(r+uintOffset[0])*1024u+g.z*64u":values?"(g.z*256u+r)*7504u":`r*${k}u`;
        const wStart=score?"c*1024u+g.z*64u":values?"(g.z*64u+c)*7504u":`c*${k}u`;
        const yStart=score?"(g.z*256u+row)*7504u":values?"(row+uintOffset[0])*1024u+g.z*64u":`row*${n}u`;
        const sums=[0,1,2,3];
        program("GEMM "+[m,n,k,!!bias,activation,add,mode],{x,w,...(bias?{bias}:{}),...(uintOffset?{uintOffset}:{}),"+y":y},`
            let r=g.y*64u+t/4u;
            let c=g.x*64u+t/4u;
            let ix=${xStart};
            let iw=${wStart};
            let lane=t%4u*4u;
            ${sums.map(j=>`var s${j}=vec4f(0.);`).join("")}
            for(var base=0u;base<${k}u;base+=16u){
                let j=base+lane;
                let store=(t/4u)*16u+lane;
                for(var d=0u;d<4u;d++){
                    aTile[store+d]=select(0.,x[ix+j+d],r<${m}u);
                    bTile[store+d]=select(0.,w[iw+j+d],c<${score?7500:n}u);
                }
                workgroupBarrier();
                for(var z=0u;z<16u;z++){
                    let u=lid.x*16u+z;
                    let v=vec4f(bTile[u],bTile[u+256u],bTile[u+512u],bTile[u+768u]);
                    ${sums.map(j=>`s${j}+=v*aTile[lid.y*16u+${j*256}u+z];`).join("")}
                }
                workgroupBarrier();
            }
            ${sums.map(j=>`{
                let row=g.y*64u+lid.y+${j*16}u;
                let start=${yStart};
                if(row<${m}u${score||values?" && row+uintOffset[0]<7500u":""}){
                    for(var d=0u;d<4u;d++){
                        let col=g.x*64u+lid.x+d*16u;
                        if(col<${n}u){
                            let h=s${j}[d]${bias?"+bias[col]":""};
                            y[start+col]=${add?`y[start+col]+${Number(add).toFixed(6)}*`:""}${activation?"gelu(h)":"h"};
                        }
                    }
                }
            }`).join("\n")}
        `,[ceil(n/64),ceil(m/64),mode?16:1],"16,16",gelu+`
            var<workgroup> aTile:array<f32,1024>;
            var<workgroup> bTile:array<f32,1024>;`);
    }
    function linear(model,name,x,y,rows,options={}){
        const {dims}=model.tensor(name+".weight");
        const w=weight(model,name+".weight"),bias=options.noBias?null:weight(model,name+".bias");
        mat(x,w,y,rows,dims.at(-1),dims.at(-2),{...options,bias});
    }
    function staging(n){
        return device.createBuffer({size:n*4,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    }
    async function read(x,out){
        pass.end();
        encoder.copyBufferToBuffer(x,0,out,0,out.size);
        device.queue.submit([encoder.finish()]);
        await out.mapAsync(GPUMapMode.READ);
        check();
        const data=new Float32Array(out.getMappedRange().slice(0));
        out.unmap();
        return data;
    }
    return {device,check,alloc,start,finish,submit,program,capture,each,weight,norm,mat,linear,staging,read,gelu};
}
