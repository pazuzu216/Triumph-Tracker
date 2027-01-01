import {effects} from "../../script/src/ui/effectExamples.js";
import {exampleMod} from "../../script/src/ui/effectDemo.js";
import {writeFileSync} from "node:fs";

const mod=Buffer.alloc(1084+(effects.length+2)*1024);
mod.write("Triumph FX13");
mod.write("M.K.",1080);
mod[950]=effects.length+2;
for(let i=0;i<mod[950];i++) mod[952+i]=i;
for(let i=0;i<31;i++) mod.writeUInt16BE(1,48+i*30);
const samples=["0xy","9xx","E9x","E8x","EFx"];
const pcm=samples.map(code=>Buffer.from(exampleMod(effects.find(e=>e.code===code),false)).subarray(2108));
pcm.push(Buffer.from(Array.from({length:640},(_,i)=>Math.round(115*Math.sin(i*Math.PI/4)))));
pcm.forEach((data,i)=>{
    if(data.length>64) data.fill(0,0,2); // Paula repeats the first word after a one-shot.
    mod.write(samples[i]||"sync",20+i*30);
    mod.writeUInt16BE(data.length/2,42+i*30);
    mod[45+i*30]=i===5?64:44;
    if(data.length===64) mod.writeUInt16BE(32,48+i*30);
});
function put(pos,row,ch,value){
    mod.writeUInt32BE(value,1084+1024*pos+row*16+ch*4);
}
const sync=(214<<16)|0x6000;
let pos=0;
for(const e of effects){
    const demo=Buffer.from(exampleMod(e,false));
    const ins=Math.max(0,samples.indexOf(e.code))+1;
    const jump=e.code==="Bxx",brk=e.code==="Dxx";
    put(pos,0,0,0xef0);
    put(pos,0,1,sync);
    put(pos,0,2,0xe01);
    put(pos,0,3,0xf06);
    put(pos,1,0,0xc00);
    put(pos,1,3,0xf7d);
    for(let i=0;i<8;i++){
        const landing=(jump||brk)&&i>=4;
        const row=landing?i-4+(brk?4:0):i+2;
        const at=1084+(landing?1024+16*row:16*i);
        let cell=demo.readUInt32BE(at);
        if(cell&0xf000) cell+=((ins-1)<<12);
        if(jump&&i===3) cell=0xb00+pos+1;
        put(pos+Number(landing),row,0,cell);
    }
    if(jump||brk) pos++;
    const end=jump?4:brk?8:10;
    const reset={E3x:0xe30,E4x:0xe40,E7x:0xe70,EFx:0xef0};
    put(pos,end,0,reset[e.code]||0xc00);
    put(pos,end,2,0xd00);
    if(e.code==="F00"){
        put(pos,5,1,sync);
        put(pos,7,1,sync);
    }
    pos++;
}
writeFileSync(process.argv[2]||"mod.fx",Buffer.concat([mod,...pcm]));
