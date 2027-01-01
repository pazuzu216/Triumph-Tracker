import {decodeBank} from "../audio/bankCodec.js";
import bankURL from "../audio/triumph.bin?url";
import {LOOPTYPE} from "../enum.js";

let pending;
async function readBank(){
    const [response,decoder]=await Promise.all([
        fetch(bankURL),import("brotli-dec-wasm").then(module=>module.default)
    ]);
    if(!response.ok) throw Error("Triumph bank unavailable");
    const packed=new Uint8Array(await response.arrayBuffer());
    const {songs,sounds,capture}=decodeBank(decoder.decompress(packed));
    for(const item of sounds){
        for(const source of item.sources){
            const {author,title}=songs[source.song];
            source.label=author+" / "+title+" / "+source.slot;
            source.search=(source.name+" "+source.label).toLowerCase();
            if(!source.name) source.name=(title.slice(0,19)+" "+source.slot);
        }
        item.capture=source=>{
            const {name,finetune,volume,start,length}=source;
            const pcm=capture(item,source);
            return {name,finetune,volume,originalSampleRate:0,
                loop:{enabled:length>2,start,length,type:LOOPTYPE.FORWARD},
                data:Array.from(pcm,v=>v/128)};
        };
    }
    return {songs,sounds};
}

export function triumphBank(){
    return pending??=readBank().catch(error=>{pending=null;throw error;});
}
