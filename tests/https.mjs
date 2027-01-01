import {execFileSync} from "node:child_process";
import {existsSync,readFileSync} from "node:fs";
import {createServer} from "node:https";
import {createHash,X509Certificate} from "node:crypto";
import {extname,resolve,sep} from "node:path";

export async function testServer(build="build",previous){
    const gitSSL="C:/Program Files/Git/usr/bin/openssl.exe";
    const pem=execFileSync(existsSync(gitSSL)?gitSSL:"openssl",[
        "req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
        "-addext","subjectAltName=IP:127.0.0.1","-keyout","-","-out","-"
    ],{encoding:"utf8",stdio:["ignore","pipe","pipe"]});
    const cert=pem.slice(pem.indexOf("-----BEGIN CERTIFICATE"));
    const spki=createHash("sha256").update(new X509Certificate(cert).publicKey.export({type:"spki",format:"der"})).digest("base64");
    let version=0, offline=false;
    const mime={".html":"text/html",".js":"application/javascript",".css":"text/css",".json":"application/json",".png":"image/png",".wasm":"application/wasm"};
    const server=createServer({cert,key:pem},(req,res)=>{
        if (offline) return req.socket.destroy();
        const path=new URL(req.url,"https://localhost").pathname;
        const root=previous&&!version?previous:build;
        const file=resolve(root,path==="/Triumph-Tracker/"?"index.html":path.slice("/Triumph-Tracker/".length));
        if (!path.startsWith("/Triumph-Tracker/") || !file.startsWith(resolve(root)+sep) || !existsSync(file)){
            res.writeHead(404).end();
            return;
        }
        let body=readFileSync(file);
        if (!previous && path==="/Triumph-Tracker/sw.js" && version) body=body.toString().replace('const cacheName = prefix + "', 'const cacheName = prefix + "'+version+'-');
        res.writeHead(200,{"Content-Type":mime[extname(file)]||"application/octet-stream","Cache-Control":"no-store"});
        res.end(body);
    });
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    return {url:"https://127.0.0.1:"+server.address().port+"/Triumph-Tracker/",spki,
        setOffline:value=>{offline=value;},
        upgrade:()=>version++,close:()=>{server.close();server.closeAllConnections();}};
}
