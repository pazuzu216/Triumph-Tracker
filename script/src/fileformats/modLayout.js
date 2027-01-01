// No tracker state here. Only consider an alternative layout if the entire
// pattern region and all declared PCM bytes account for the file exactly.
export function modChannels(id){
    if(["M.K.","M!K!","M&K!","FLT4","N.T."].includes(id)) return 4;
    return /^(?:[2-9]CHN|[12][0-9]CH|3[0-2]CH)$/.test(id) ? parseInt(id,10) : 0;
}

export function signature(buffer){
    return buffer.byteLength>=1084 ? String.fromCharCode(...new Uint8Array(buffer,1080,4)) : "";
}

export function oldLayout(buffer){
    if(buffer.byteLength<1624) return false;
    const data=new Uint8Array(buffer), view=new DataView(buffer);
    if(!data[470] || data[470]>128) return false;
    let pcm=0;
    for(let i=20;i<470;i+=30){
        if(data[i+24] || data[i+25]>64) return false;
        pcm+=view.getUint16(i+22)*2;
    }
    const patterns=(data.length-600-pcm)/1024;
    if(!Number.isInteger(patterns)||patterns<1||patterns>100) return false;
    const active=1+Math.max(...data.subarray(472,472+data[470]));
    if(active>patterns || (active!==patterns && 1+Math.max(...data.subarray(472,600))!==patterns)) return false;
    for(let i=600;i<600+patterns*1024;i+=4) if(data[i]&240) return false;
    return true;
}

export function modLayout(buffer){
    const id=signature(buffer);
    let channels=modChannels(id);
    const warnings=[];
    if(!channels){
        if(id==="FLT8") throw Error("FLT8 / paired patterns unsupported");
        if(!oldLayout(buffer)) throw Error("Unknown or incomplete MOD header");
        const src=new Uint8Array(buffer), dst=new Uint8Array(src.length+484);
        dst.set(src.subarray(0,470));
        dst.set(src.subarray(470,600),950);
        dst.set([77,46,75,46],1080);
        dst.set(src.subarray(600),1084);
        const view=new DataView(dst.buffer);
        for(let i=20;i<470;i+=30){
            const start=view.getUint16(i+26);
            if(start%2 && view.getUint16(i+28)>1) throw Error("SoundTracker / odd loop start cannot be converted exactly");
            view.setUint16(i+26,start>>1);
        }
        buffer=dst.buffer;
        channels=4;
        warnings.push("SoundTracker 15 / converted to 31 slots, check effects and tempo");
    }
    const bytes=new Uint8Array(buffer), view=new DataView(buffer);
    const length=bytes[950], stride=channels*256;
    if(!length||length>128) throw Error("Invalid song length");
    let pcm=0;
    for(let i=20;i<950;i+=30) pcm+=view.getUint16(i+22)*2;
    let count=1+Math.max(...bytes.subarray(952,1080));
    const active=1+Math.max(...bytes.subarray(952,952+length));
    const available=(bytes.length-1084-pcm)/stride;
    if(count>active && available===active){
        buffer=buffer.slice(0);
        new Uint8Array(buffer).fill(0,952+length,1080);
        warnings.push("Unused order entries ignored in working copy");
        count=active;
    }
    if(count>(channels===4?100:128)) throw Error("Invalid pattern number");
    if(available<count) throw Error("Truncated MOD / missing "+(1084+count*stride+pcm-bytes.length)+" bytes / no repair");
    const tail=bytes.length-1084-count*stride-pcm;
    if(tail) warnings.push("Extra bytes preserved / "+tail);
    return {buffer,channels,count,length,tail,offset:1084+count*stride,warnings,
        id:modChannels(id)?id:"SoundTracker 15"};
}

export function breakRow(value,length=64){
    const row=(value>>4)*10+(value&15);
    return row<length ? row : 0;
}
