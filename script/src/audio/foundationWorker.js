import {directory} from "./foundationStore.js";
import {generate} from "./foundationRuntime.js";

self.onmessage=async({data})=>{
    try{
        const gpu=await navigator.gpu?.requestAdapter();
        if(!gpu||!gpu.features.has("shader-f16"))throw Error("WebGPU with FP16 required");
        const files=[];
        const dir=await directory();
        for(const f of data.manifest.files){
            const blob=await (await dir.getFileHandle(f.sha256)).getFile();
            if(blob.size!==f.size)throw Error("Incomplete model / reinstall Foundation");
            files.push(new File([blob],f.name));
        }
        await generate(files,data);
        postMessage({done:true});
    }catch(e){
        let error=e?.message||String(e);
        if(e.name==="NotFoundError")error="Model missing / reinstall Foundation";
        if(/device lost|device was lost/i.test(error))error="WebGPU device lost / reopen generator";
        if(/out of memory|allocation failed/i.test(error))error="Not enough memory for Foundation";
        postMessage({error});
    }
};
