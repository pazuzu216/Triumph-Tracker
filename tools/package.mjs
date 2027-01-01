import {readFileSync,writeFileSync,readdirSync,mkdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {zipSync,unzipSync} from "fflate";
import assert from "node:assert/strict";
import {relative,join,sep} from "node:path";

const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const {version}=JSON.parse(readFileSync("package.json"));
const label=version.replace(/\.0$/,"");
const files={};
for(const f of readdirSync("server",{recursive:true,withFileTypes:true})){
    if(!f.isFile()) continue;
    const path=join(f.parentPath,f.name),name=relative("server",path).split(sep).join("/");
    assert(!/\.(gguf|onnx|safetensors|exe|dll|py|map|log|zip)$/i.test(name));
    files[name]=readFileSync(path);
}
const manifest=Object.keys(files).find(x=>/^manifest-.*json$/.test(x));
assert.equal(JSON.parse(files[manifest]).name,"Triumph Tracker "+label);
assert.equal(JSON.parse(files["package.json"]).version,version);
assert(files["index.html"].equals(files["latest.html"]));
for(const key of ["NOTICE.txt","Foundation-LICENSE.md","Stability-Community-License.txt","ASSETS.md","THIRD-PARTY.md","license.txt","dev.html","skin/spritesheet_v6.png"])
    assert(files[key].length && files["sw.js"].includes(key),key);
mkdirSync("release",{recursive:true});
let sums="";
function pack(name,entries){
    const bytes=zipSync(Object.fromEntries(Object.keys(entries).sort().map(k=>[k,entries[k]])),{level:9,mtime:new Date(2025,0,1)});
    const decoded=unzipSync(bytes);
    for(const k of Object.keys(entries)) assert(entries[k].equals(decoded[k]),k);
    writeFileSync("release/"+name,bytes);
    sums+=digest(bytes)+"  "+name+"\n";
    console.log(name,Object.keys(entries).length,bytes.length);
    return decoded;
}
pack("Triumph-Tracker-"+label+"-server.zip",files);
if(process.argv[2]){
    const prev=readFileSync(process.argv[2]);
    assert.equal(digest(prev),"2b164769a86b4c4596fc955cb66c682e4a83105730edda4c14f7cbe7aaa06e1e","Expected original Evolution RC2 ZIP");
    const old=unzipSync(prev);
    const update=Object.fromEntries(Object.entries(files).filter(([key,v])=>!old[key]||!v.equals(old[key])));
    const patched={...old,...pack("Triumph-Tracker-RC2-to-"+label+"-update.zip",update)};
    for(const [key,v] of Object.entries(files))assert(v.equals(patched[key]),key);
}
writeFileSync("release/SHA256SUMS.txt",sums);
