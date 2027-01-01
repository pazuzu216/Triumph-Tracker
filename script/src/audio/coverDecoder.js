// Incremental BART decoder. Project the audio once per window and reuse
// bind groups for all tokens. Only the logits leave the GPU each step.
import {reduce} from "./coverGPU.js";

const scratch="var<workgroup> scratch:array<f32,128>;";
function vector(gpu,w,x,y,b,activate=false,cache=null){
    const rows=b?b.size/4:31678;
    gpu.program("BART dot "+[!!b,activate,!!cache],{vecW:w,vecX:x,...(b?{b}:{}),...(cache?{uintPos:cache}:{}),"+y":y},`
        var s=0.;
        let n=arrayLength(&vecX);
        for(var j=t;j<n;j+=128u){s+=dot(vecW[g.x*n+j],vecX[j]);}
        ${reduce("s","total")}
        if(t==0u){
            let a=total${b?"+b[g.x]":""};
            y[${cache?"uintPos[0]*512u+":""}g.x]=${activate?"gelu(a)":"a"};
        }
    `,[rows],"128",scratch+gpu.gelu);
}

function attention(gpu,q,key,value,scores,y,pos){
    const cap=pos?5120:7500;
    const count=pos?"uintPos[0]+1u":"7500u";
    const size=pos?{uintPos:pos}:{};
    gpu.each("decoder QK "+cap,8*cap,{...size,vecQ:q,vecK:key,"+scores":scores},`
        let h=i/${cap}u;
        let j=i%${cap}u;
        if(j<${count}){
            var s=0.;
            for(var d=0u;d<16u;d++){
                let offset=h*16u+d;
                s+=dot(vecQ[offset],vecK[j*128u+offset]);
            }
            scores[i]=s*0.125;
        }`);
    gpu.program("decoder softmax "+cap,{...size,"+scores":scores},`
        let offset=g.x*${cap}u;
        var peak=-1e30f;
        for(var j=t;j<${count};j+=128u){peak=max(peak,scores[offset+j]);}
        ${reduce("peak","hi","max")}
        var sum=0.;
        for(var j=t;j<${count};j+=128u){
            let a=exp(scores[offset+j]-hi);
            scores[offset+j]=a;sum+=a;
        }
        ${reduce("sum","den")}
        for(var j=t;j<${count};j+=128u){scores[offset+j]/=den;}
    `,[8],"128",scratch);
    gpu.program("decoder AV "+cap,{...size,scores,value,"+y":y},`
        let h=g.x/64u;
        var sum=0.;
        for(var j=t;j<${count};j+=128u){sum+=scores[h*${cap}u+j]*value[j*512u+g.x];}
        ${reduce("sum","total")}
        if(t==0u){y[g.x]=total;}
    `,[512],"128",scratch);
}

export function decoder(gpu,model,memory){
    const {alloc,weight,linear,norm}=gpu;
    gpu.start();
    const position=alloc(2),embed=weight(model,"token_embedding.weight"),pos=weight(model,"decoder.embed_positions.weight");
    const logits=alloc(31678),stage=gpu.staging(31678);
    const q=alloc(512),att=alloc(512),scores=alloc(8*7500),wide=alloc(2048);
    const a=alloc(512),b=alloc(512),h=alloc(512);
    const layers=Array.from({length:6},(_,i)=>{
        const p="decoder.layers."+i+".";
        function project(name){
            const w=weight(model,p+name+".weight"),bias=weight(model,p+name+".bias");
            return (x,y,activate=false,cache=null)=>vector(gpu,w,x,y,bias,activate,cache);
        }
        const keys=alloc(7500*512),values=alloc(7500*512);
        linear(model,p+"encoder_attn.k_proj",memory,keys,7500);
        linear(model,p+"encoder_attn.v_proj",memory,values,7500);
        const prevKeys=alloc(5120*512),prevValues=alloc(5120*512);
        const self=project("self_attn.q_proj"),k=project("self_attn.k_proj"),v=project("self_attn.v_proj");
        const out=project("self_attn.out_proj"),cross=project("encoder_attn.q_proj"),combine=project("encoder_attn.out_proj");
        const up=project("fc1"),down=project("fc2");
        return ()=>{
            self(h,q);
            k(h,prevKeys,false,position);
            v(h,prevValues,false,position);
            attention(gpu,q,prevKeys,prevValues,scores,att,position);
            out(att,a);
            norm(model,p+"self_attn_layer_norm",a,b,1,512,1e-5,false,h);
            cross(b,q);
            attention(gpu,q,keys,values,scores,att);
            combine(att,a);
            norm(model,p+"encoder_attn_layer_norm",a,h,1,512,1e-5,false,b);
            up(h,wide,true);
            down(wide,a);
            norm(model,p+"final_layer_norm",a,b,1,512,1e-5,false,h);
            gpu.each("next",512,{b,"+h":h},"h[i]=b[i];");
        };
    });
    gpu.submit();
    const step=gpu.capture(()=>{
        gpu.each("embed",512,{uintPos:position,embed,pos,"+a":a},
            "a[i]=embed[uintPos[1]*512u+i]+pos[(uintPos[0]+2u)*512u+i];");
        norm(model,"decoder.layernorm_embedding",a,h,1,512);
        for(const layer of layers)layer();
    });
    const predict=gpu.capture(()=>vector(gpu,embed,h,logits));
    return {
        async next(id,index,prefix){
            gpu.device.queue.writeBuffer(position,0,new Uint32Array([index,id]));
            gpu.start();
            step();
            if(prefix){
                gpu.submit();
                if(index%32===31)await gpu.device.queue.onSubmittedWorkDone();
                return;
            }
            predict();
            return gpu.read(logits,stage);
        },
        async close(){
            stage.destroy();
            gpu.start();
            await gpu.finish();
        }
    };
}
