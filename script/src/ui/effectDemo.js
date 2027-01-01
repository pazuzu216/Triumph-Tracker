import {notes,effectFor} from "./effectExamples.js";

// Generate a tiny MOD with a private 64-byte waveform. The reference and
// effect versions differ only in the selected command.
function waveform(effect){
    const id=effect.code;
    const size=id==="9xx" || id==="E9x"?2048:64;
    const pcm=new Int8Array(size);
    const loop=Int8Array.from({length:64},(_,i)=>Math.round(62*Math.sin(i*Math.PI/32)+
        (i<32?27:-27)+(i%2?16:-16)));
    for(let i=0;i<size;i++){
        if (id==="9xx"){
            pcm[i]=loop[(i*(i>=1024?3:1))%64];
        } else if (id==="E9x"){
            pcm[i]=Math.round(loop[i%64]*Math.exp(-i/220));
        } else {
            pcm[i]=loop[i%64];
        }
    }
    return pcm;
}

export function exampleRows(effect,plain){
    const rows=effect.cells.map(cell=>{
        const fx=cell.slice(1);
        const active=fx!=="000" && effectFor(fx)===effect;
        return {key:cell[0],fx:plain && active?"000":fx,active};
    });
    if (!plain && (effect.code==="Bxx" || effect.code==="Dxx")){
        // Show the landing rows from the second position after the jump.
        rows.length=4;
        const destination=effect.code==="Dxx"?4:0;
        ["H","A","G","H"].forEach((key,i)=>rows.push({key,fx:"000",target:destination+i}));
    }
    return rows;
}

export function exampleMod(effect,plain){
    const rows=exampleRows(effect,plain);
    const pcm=waveform(effect);
    const patterns=rows[4].target===undefined?1:2;
    const data=new Uint8Array(1084+patterns*1024+pcm.length);
    const view=new DataView(data.buffer);
    view.setUint16(42,pcm.length/2);
    data[45]=44;
    if (pcm.length===64) view.setUint16(48,32);
    data[950]=patterns;
    if (patterns===2) data[953]=1;
    data.set([77,46,75,46],1080);
    for (const [i,{key,fx,target}] of rows.entries()){
        const at=1084+(target===undefined?i*16:1024+target*16);
        const period=notes[key.toUpperCase()]?.[1] || 0;
        const instrument=period && key===key.toUpperCase()?1:0;
        view.setUint32(at,(period<<16)|(instrument<<12)|parseInt(fx,16));
    }
    const end=patterns===2?1024+16*(rows[7].target+1):8*16;
    view.setUint16(1084+end+2,0xf00);
    data.set(pcm,1084+patterns*1024);
    return data.buffer;
}
