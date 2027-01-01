// Standard double-density DOS disks. Write a new, non-bootable OFS volume.
const blocks=1760, root=880;
function check(ok){
    if (!ok) throw Error("Invalid or unsupported Amiga disk");
}
export function createADF(files){
    const out=new Uint8Array(blocks*512), view=new DataView(out.buffer);
    const put=(b,w,n)=>view.setUint32(b*512+w*4,n);
    const get=(b,w)=>view.getUint32(b*512+w*4);
    function checksum(b,w=5){
        let sum=0;
        for(let i=0;i<128;i++) sum+=get(b,i);
        put(b,w,-sum);
    }
    function header(b,name,type){
        put(b,0,2);
        put(b,127,type);
        out[b*512+432]=name.length;
        out.set(new TextEncoder().encode(name),b*512+433);
        put(b,105,Math.floor(Date.now()/86400000)-2922);
    }
    out.set([68,79,83,0]);
    put(0,2,root);
    header(root,"Triumph",1);
    put(root,3,72);
    put(root,78,-1);
    put(root,79,881);
    const used=new Set([0,1,root,881]);
    let next=2;
    function alloc(){
        while(used.has(next)) next++;
        if(next>=blocks) throw Error("DF0: disk full");
        used.add(next);
        return next++;
    }
    const names=new Set();
    for(const [path,data] of Object.entries(files)){
        const name=path.replace(/[^a-z0-9_.-]/gi,"_").slice(0,30);
        if(!name || names.has(name.toUpperCase())) throw Error("Duplicate DF0: filename");
        names.add(name.toUpperCase());
        let hash=name.length;
        for(const c of name.toUpperCase()) hash=(hash*13+c.charCodeAt(0))&2047;
        const slot=6+hash%72, file=alloc();
        header(file,name,-3);
        put(file,81,data.length);
        put(file,124,get(root,slot));
        put(root,slot,file);
        const parts=Array.from({length:Math.ceil(data.length/488)},alloc);
        put(file,4,parts[0]||0);
        let b=file;
        for(let i=0;;i+=72){
            const group=parts.slice(i,i+72);
            put(b,1,b);
            put(b,2,group.length);
            put(b,125,b===file?root:file);
            group.forEach((part,j)=>put(b,77-j,part));
            const extension=i+72<parts.length?alloc():0;
            put(b,126,extension);
            checksum(b);
            if(!extension) break;
            b=extension;
            put(b,0,16);
            put(b,127,-3);
        }
        parts.forEach((part,i)=>{
            const chunk=data.subarray(i*488,(i+1)*488);
            [8,file,i+1,chunk.length,parts[i+1]||0].forEach((v,w)=>put(part,w,v));
            out.set(chunk,part*512+24);
            checksum(part);
        });
    }
    for(let i=2;i<blocks;i++) if(!used.has(i)){
        const w=1+((i-2)>>5);
        put(881,w,get(881,w)|(1<<((i-2)%32)));
    }
    checksum(881,0);
    checksum(root);
    return out;
}

export function readADF(data){
    check(data.length===blocks*512 && data[0]===68 && data[1]===79 && data[2]===83 && data[3]<=5);
    const view=new DataView(data.buffer,data.byteOffset,data.length);
    const get=(b,w)=>view.getUint32(b*512+4*w);
    const seen=new Set(), result=[], ffs=data[3]&1;
    function claim(b){
        check(b>=2 && b<blocks && !seen.has(b));
        seen.add(b);
    }
    function directory(dir,path,depth){
        check(depth<64 && get(dir,0)===2);
        for(let i=6;i<78;i++){
            for(let b=get(dir,i);b;b=get(b,124)){
                claim(b);
                const at=b*512+432;
                check(data[at]<=30 && get(b,0)===2);
                const name=path+String.fromCharCode(...data.subarray(at+1,at+1+data[at]));
                if(get(b,127)===2) directory(b,name+"/",depth+1);
                if(get(b,127)!==0xfffffffd) continue;
                const size=get(b,81);
                check(size<=data.length);
                const bytes=new Uint8Array(size);
                let offset=0;
                for(let h=b;h;h=get(h,126)){
                    if(h!==b){claim(h);check(get(h,0)===16);}
                    check(get(h,2)<=72);
                    for(let j=0;j<get(h,2);j++){
                        const p=get(h,77-j);
                        claim(p);
                        const n=Math.min(size-offset,ffs?512:488);
                        check(n>0 && (ffs || (get(p,0)===8 && get(p,3)===n)));
                        bytes.set(data.subarray((p+1)*512-(ffs?512:488),(p+1)*512-(ffs?512:488)+n),offset);
                        offset+=n;
                    }
                }
                check(offset===size);
                result.push({name,bytes});
            }
        }
    }
    claim(root);
    directory(root,"",0);
    return result;
}
