// Browser port of MERT-v2-FullSong with the SheetSage2 attention adapters.
// See ServeurpersoCom/yue2.cpp src/mert.h and src/sheetsage.h (MIT).
import {reduce} from "./coverGPU.js";

const frames=7500,hidden=frames*1024;
function depthwise(gpu,model,path,x,y,n,c,taps){
    const w=gpu.weight(model,path+".weight");
    const bias=taps===7?gpu.weight(model,path+".bias"):null;
    gpu.each("depthwise "+[n,c,taps],n*c,{x,w,...(bias?{bias}:{}),"+y":y},`
        let k=i%${c}u;
        var s=${bias?"bias[k]":"0."};
        for(var j=0u;j<${taps}u;j++){
            let r=i+j*${c}u-${(taps>>1)*c}u;
            if(r<${n*c}u){s+=x[r]*w[k*${taps}u+j];}
        }
        y[i]=s;`);
}

function response(gpu,model,path,x,n,c){
    const mag=gpu.alloc(c),w=gpu.weight(model,path+".weight"),b=gpu.weight(model,path+".bias");
    gpu.program("magnitude "+c,{x,"+mag":mag},`
        var s=0.;
        for(var j=t;j<${n}u;j+=128u){
            let a=x[j*${c}u+g.x];s+=a*a;
        }
        ${reduce("s","sq")}
        if(t==0u){mag[g.x]=sqrt(sq);}
    `,[c],"128","var<workgroup> scratch:array<f32,128>;");
    gpu.program("normalize "+c,{"+mag":mag},`
        var s=0.;
        for(var j=t;j<${c}u;j+=128u){s+=mag[j];}
        ${reduce("s","sum")}
        for(var j=t;j<${c}u;j+=128u){mag[j]/=sum/${c}.+0.000001;}
    `,[1],"128","var<workgroup> scratch:array<f32,128>;");
    gpu.each("GRN "+c,n*c,{"+x":x,mag,w,b},`
        let k=i%${c}u;
        x[i]+=x[i]*mag[k]*w[k]+b[k];`);
}

async function subsample(gpu,model,mel,progress){
    let x=gpu.alloc(mel.length,mel),n=30000,c=128;
    for(const [stage,count] of model.config.subsampling_depths.entries()){
        const path="subsampling_module."+stage+".";
        if(stage){
            gpu.start();
            const next=model.config.subsampling_channels[stage],name=path+"resampling_layer.";
            const a=gpu.alloc(n*c),y=gpu.alloc(n/2*next);
            gpu.norm(model,name+"0",x,a,n,c,1e-6);
            const kernel=model.tensor(name+"2.weight").data,paired=new Float32Array(kernel.length);
            for(let i=0;i<kernel.length;i++)paired[Math.floor(i/(2*c))*2*c+(i%2)*c+((i>>1)%c)]=kernel[i];
            gpu.mat(a,gpu.alloc(paired.length,paired),y,n/2,next,2*c,{bias:gpu.weight(model,name+"2.bias")});
            x=y;n/=2;c=next;
            await gpu.finish([x]);
        }
        progress("MERT • ConvNeXt "+(stage+1)+"/3");
        for(let j=0;j<count;j++){
            gpu.start();
            const prefix=path+"convnext_layers."+j+".",p=prefix+"pointwise_block.";
            const a=gpu.alloc(n*c),b=gpu.alloc(n*c),up=gpu.alloc(n*c*4);
            depthwise(gpu,model,prefix+"depthwise_block.1",x,a,n,c,7);
            gpu.norm(model,p+"0",a,b,n,c,1e-6);
            gpu.linear(model,p+"1",b,up,n,{activation:true});
            response(gpu,model,p+"3",up,n,c*4);
            gpu.linear(model,p+"4",up,x,n,{add:1});
            await gpu.finish([x]);
        }
    }
    return x;
}

function projection(gpu,mert,head,path,x,y){
    // (W + alpha/rank B A) x, without re-quantizing the merged weights.
    const name="adapter."+path+".lora_";
    gpu.linear(mert,path,x,y,frames);
    const a=gpu.weight(head,name+"A.weight"),b=gpu.weight(head,name+"B.weight");
    const low=gpu.alloc(frames*64);
    gpu.mat(x,a,low,frames,64,1024);
    gpu.mat(low,b,y,frames,1024,64,{add:head.config.lora_alpha/head.config.lora_rank});
}

function rotate(gpu,x){
    gpu.each("NeoX",hidden/2,{"+x":x},`
        let j=i%32u;
        let a=i/32u*64u+j;
        let phase=f32(i/512u)*pow(10000.,-f32(j)/32.);
        let u=x[a];let v=x[a+32u];
        x[a]=cos(phase)*u-sin(phase)*v;
        x[a+32u]=cos(phase)*v+sin(phase)*u;`);
}

function attention(gpu,q,k,v,out){
    // Transpose and pad the value rows to a multiple of 16. No padding
    // participates in the softmax, even at the last partial query batch.
    const vt=gpu.alloc(7504*1024),scores=gpu.alloc(16*256*7504);
    gpu.each("transpose",hidden,{v,"+vt":vt},"vt[i%1024u*7504u+i/1024u]=v[i];");
    for(let row=0;row<frames;row+=256){
        const uintOffset=gpu.alloc(1,new Uint32Array([row]));
        gpu.mat(q,k,scores,256,7504,64,{mode:"score",uintOffset});
        gpu.program("MERT softmax",{"+s":scores},`
            let start=g.x*7504u;
            var hi=-1e30f;
            for(var j=t;j<7500u;j+=128u){hi=max(hi,s[start+j]);}
            ${reduce("hi","peak","max")}
            var sum=0.;
            for(var j=t;j<7500u;j+=128u){
                let a=exp((s[start+j]-peak)*0.125);
                s[start+j]=a;sum+=a;
            }
            ${reduce("sum","den")}
            for(var j=t;j<7504u;j+=128u){s[start+j]=select(0.,s[start+j]/den,j<7500u);}
        `,[16*256],"128","var<workgroup> scratch:array<f32,128>;");
        gpu.mat(scores,vt,out,256,64,7504,{mode:"values",uintOffset});
    }
}

function mixState(gpu,x,mix,factor){
    const scale=gpu.alloc(1,new Float32Array([factor]));
    gpu.each("mix",hidden,{x,scale,"+mix":mix},"mix[i]+=x[i]*scale[0];");
}

export async function encode(gpu,mert,head,mel,progress,inspect){
    let x=await subsample(gpu,mert,mel,progress);
    await inspect?.("subsampled",x);
    const weights=Array.from(head.tensor("layer_weight").data,Math.exp),sum=weights.reduce((a,b)=>a+b);
    const mixed=gpu.alloc(hidden);
    for(let layer=0;layer<24;layer++){
        progress("MERT • "+(layer+1)+"/24");
        const p="layers."+layer+".";
        gpu.start();
        mixState(gpu,x,mixed,weights[layer]/sum);
        const a=gpu.alloc(hidden),b=gpu.alloc(hidden),up=gpu.alloc(hidden*4);
        function ffn(index){
            const path=p+"ffn"+index;
            gpu.norm(mert,path+"_layer_norm",x,a,frames,1024);
            gpu.linear(mert,path+".w_1",a,up,frames,{activation:true});
            gpu.linear(mert,path+".w_2",up,x,frames,{add:0.5});
        }
        ffn(1);
        gpu.norm(mert,p+"attn_layer_norm",x,a,frames,1024);
        const [q,k,v]=["query","key","value"].map(type=>{
            const buf=gpu.alloc(hidden);
            projection(gpu,mert,head,p+"attn."+type+"_proj",a,buf);
            return buf;
        });
        rotate(gpu,q);rotate(gpu,k);
        attention(gpu,q,k,v,b);
        projection(gpu,mert,head,p+"attn.out_proj",b,a);
        gpu.each("residual",hidden,{a,"+x":x},"x[i]+=a[i];");

        const conv=p+"conv_module.",block=conv+"conv_block.";
        gpu.norm(mert,conv+"layer_norm",x,a,frames,1024);
        gpu.linear(mert,block+"1",a,up,frames,{noBias:true});
        gpu.each("GLU",hidden,{up,"+a":a},`
            let j=i/1024u*2048u+i%1024u;
            a[i]=up[j]/(1.+exp(-up[j+1024u]));`);
        depthwise(gpu,mert,block+"3",a,b,frames,1024,31);
        gpu.norm(mert,block+"4.1",b,a,frames,1024,1e-5,true);
        gpu.linear(mert,block+"6",a,x,frames,{add:1,noBias:true});
        ffn(2);
        gpu.norm(mert,p+"final_layer_norm",x,b,frames,1024);
        x=b;
        await gpu.finish([x,mixed]);
    }
    await inspect?.("backbone",x);
    gpu.start();
    mixState(gpu,x,mixed,weights[24]/sum);
    const memory=gpu.alloc(frames*512);
    gpu.linear(head,"encoder_projection",mixed,memory,frames);
    await gpu.finish([memory]);
    await inspect?.("memory",memory);
    return memory;
}
