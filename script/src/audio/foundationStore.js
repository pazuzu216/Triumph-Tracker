const key="triumph.foundation.active";
export function installed(){
    return JSON.parse(localStorage.getItem(key)||"null");
}
export async function directory(){
    return (await navigator.storage.getDirectory()).getDirectoryHandle("foundation",{create:true});
}
export async function removeModel(){
    localStorage.removeItem(key);
    const root=await navigator.storage.getDirectory();
    try{await root.removeEntry("foundation",{recursive:true});}
    catch(e){if(e.name!=="NotFoundError")throw e;}
}
async function verify(blob,file){
    if(blob.size!==file.size)return false;
    const bytes=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
    return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("")===file.sha256;
}
export async function install(report,confirm,signal,localFiles){
    const remote=localFiles?null:await (await import("./foundationDownload.js")).foundationDownload(signal);
    function local(name){
        const file=localFiles.find(f=>f.name===name);
        if(!file)throw Error("Missing "+name);
        return file;
    }
    const manifest=remote?remote.manifest:JSON.parse(await local("manifest.json").text());
    const {files}=manifest;
    if(!Array.isArray(files)||!files.every(f=>/^(tokenizer\.json|(dit|cond|dec)(\.onnx|\.\d+\.bin))$/.test(f.name)
        &&/^[a-f0-9]{64}$/.test(f.sha256)&&Number.isSafeInteger(f.size)&&f.size>0)
        ||new Set(files.map(f=>f.name)).size!==files.length
        ||!["dit.onnx","cond.onnx","dec.onnx","tokenizer.json"].every(k=>files.some(f=>f.name===k)))
        throw Error("Invalid Foundation package");
    const dir=await directory(),pending=[];
    for(const [i,f] of files.entries()){
        signal.throwIfAborted();
        try{
            const saved=await (await dir.getFileHandle(f.sha256)).getFile();
            if(saved.size)report("Checking "+(i+1)+" / "+files.length);
            if(await verify(saved,f))continue;
        }catch(e){if(e.name!=="NotFoundError")throw e;}
        pending.push(f);
    }
    const total=list=>list.reduce((s,f)=>s+f.size,0);
    const {usage,quota}=await navigator.storage.estimate();
    if(quota-usage<total(pending))throw Error("Need "+Math.ceil(total(pending)/1e6)+" MB free storage");
    signal.throwIfAborted();
    const size=total(files),left=total(pending);
    const network=remote?pending.reduce((n,f)=>n+remote.size(f),0):0;
    if(!await confirm(size,left,network))return;
    let done=0,last=-1;
    function progress(n){
        const mb=Math.floor((done+n)/1e6);
        if(mb===last)return;
        last=mb;
        report("Hugging Face / "+mb+" / "+Math.ceil(network/1e6)+" MB");
    }
    for(const [i,f] of pending.entries()){
        signal.throwIfAborted();
        report("Installing "+(i+1)+" / "+pending.length+" "+f.name);
        const blob=remote?await remote.download(f,progress):local(f.name);
        if(!await verify(blob,f))throw Error("Checksum failed "+f.name);
        signal.throwIfAborted();
        const stream=await (await dir.getFileHandle(f.sha256,{create:true})).createWritable();
        await blob.stream().pipeTo(stream,{signal});
        if(remote)done+=remote.size(f);
    }
    signal.throwIfAborted();
    localStorage.setItem(key,JSON.stringify(manifest));
    report("Foundation ready");
}
