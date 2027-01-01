import {unzipSync} from "fflate";

const limit=32*1024*1024;
export function zipEntries(data){
    if(data.length>limit)throw Error("Archive exceeds 32 MiB");
    let budget=limit,count=0;
    const files=unzipSync(data,{filter:entry=>{
        if(++count>2048 || (budget-=entry.originalSize)<0)throw Error("Archive too large");
        return true;
    }});
    return Object.entries(files).filter(([,bytes])=>bytes.length).map(([name,bytes])=>({name,bytes}));
}

function entryScore(name){
    const base=name.split(/[\\/]/).pop();
    if(!base || base.startsWith("._") || /(^|[\\/])__MACOSX[\\/]/i.test(name))return -1;
    if(/^mod\.|\.(mod|xm|s3m)$/i.test(base))return 2;
    return /\.(wav|raw|iff|8svx|sample|aiff?|mp3|ogg|flac|opus)$/i.test(base)?1:0;
}

// Resolve the actual file before the editor decides whether to ask about
// replacing a song or an instrument. Never dispatch an unchecked inner ZIP.
export async function unpackFileData(data,name,type){
    if(data.byteLength>limit)throw Error("Archive exceeds 32 MiB");
    if(type==="ZIP"){
        let chosen,score=-1;
        for(const entry of zipEntries(new Uint8Array(data))){
            const rank=entryScore(entry.name);
            if(rank<0)continue;
            if(rank>score || (rank===score && entry.bytes.length>chosen.bytes.length)){
                chosen=entry;
                score=rank;
            }
        }
        if(!chosen)throw Error("Empty ZIP archive");
        const {bytes}=chosen;
        return {name:chosen.name.split(/[\\/]/).pop(),data:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
    }
    const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
    const reader=stream.getReader(),chunks=[];
    let size=0;
    while(true){
        const {done,value}=await reader.read();
        if(done)break;
        if((size+=value.length)>limit){
            await reader.cancel();
            throw Error("Archive too large");
        }
        chunks.push(value);
    }
    if(!size)throw Error("Empty GZIP archive");
    return {name:name.replace(/\.(gz|gzip)$/i,""),data:await new Blob(chunks).arrayBuffer()};
}
