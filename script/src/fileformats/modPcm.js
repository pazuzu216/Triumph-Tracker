// Used by both the normal MOD writer and the recovery worker. Preserve the
// same rounding, signed byte range and word padding in both paths.
export function writeModPcm(buffer,offset,samples,tail=0){
    const bytes=new Int8Array(buffer);
    for (const sample of samples){
        if (!sample?.length) continue;
        const {length,data}=sample;
        for (let j=0;j<length;j++){
            bytes[offset++]=Math.max(-128,Math.min(127,Math.round(data[j]*128)));
        }
        if (length & 1) bytes[offset++]=0;
    }
    if (offset+tail!==buffer.byteLength) throw new Error("MOD sample length mismatch");
    return offset+tail;
}
