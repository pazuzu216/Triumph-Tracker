// Reverse each block once. Shorter samples may reference a slice of a longer one.
export function decodeBank(data){
    const end=4+new DataView(data.buffer,data.byteOffset).getUint32(0);
    const {songs,sounds,blocks}=JSON.parse(new TextDecoder().decode(data.subarray(4,end)));
    const audio=data.subarray(end);
    let offset=0;
    for(const [size,order] of blocks){
        if(!Number.isInteger(size)||size<=0||offset+size>audio.length||![0,1,2].includes(order))
            throw Error("Invalid Triumph bank block");
        for(let pass=0;pass<order;pass++){
            for(let i=offset+1;i<offset+size;i++) audio[i]+=audio[i-1];
        }
        offset+=size;
    }
    if(offset!==audio.length) throw Error("Incomplete Triumph bank");
    function capture(item,source){
        const pcm=new Int8Array(source.size);
        pcm.set(audio.subarray(item.offset,item.offset+item.size),source.lead);
        return pcm;
    }
    return {songs,sounds,capture};
}
