import { defineConfig } from "vite";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { createHash } from "node:crypto";

export default defineConfig({
    base: "./",
    optimizeDeps: {entries:["dev.html"],include:["onnxruntime-web/webgpu","@huggingface/tokenizers","mediabunny","@mediabunny/flac-encoder","@mediabunny/mp3-encoder","@mediabunny/aac-encoder"]},
    server: { open: "/dev.html",port:5180,watch:{ignored:["**/.evolution/**"]} },
    preview:{port:4174},
    build: { outDir: "build", assetsDir: "", rollupOptions: {input: "dev.html"} },
    plugins: [{
        name: "tracker-assets",
        apply: "build",
        writeBundle({dir}, bundle) {
            mkdirSync(dir + "/skin", {recursive: true});
            const assets = ["skin/spritemap_v6.json", "skin/spritesheet_v6.png",
                "favicon.ico", "iconmaskable.png", "icon48.png", "icon192.png", "icon512.png", "NOTICE.txt", "Foundation-LICENSE.md", "Stability-Community-License.txt", "ASSETS.md", "THIRD-PARTY.md", "license.txt", "yue2-LICENSE.txt",
                "onnxruntime-LICENSE.txt", "onnxruntime-NOTICES.txt"];
            for (const path of assets) {
                copyFileSync(path, dir + "/" + path);
            }
            for(const [source,target] of [["@huggingface/tokenizers/LICENSE","tokenizers-LICENSE.txt"],["brotli-dec-wasm/LICENSE-MIT.txt","brotli-LICENSE.txt"],
                ["fflate/LICENSE","fflate-LICENSE.txt"],
                ["@kirinsaninc/lhats/LICENSE","lhats-LICENSE.txt"],["@kirinsaninc/lhats/NOTICE.md","lhats-NOTICE.txt"]]){
                copyFileSync("node_modules/"+source,dir+"/"+target);
                assets.push(target);
            }
            copyFileSync("node_modules/@fontsource/vt323/LICENSE", dir + "/VT323-LICENSE.txt");
            copyFileSync(dir + "/dev.html", dir + "/index.html");
            // A distinct path also reaches the server through older cache-first workers.
            copyFileSync(dir + "/dev.html", dir + "/latest.html");
            // The canvas UI only needs the version for its update check.
            const {version: appVersion} = JSON.parse(readFileSync("package.json", "utf8"));
            writeFileSync(dir + "/package.json", JSON.stringify({version: appVersion}));

            // Include lazy chunks as well as the files fetched by the original canvas UI.
            const files = [...new Set([...Object.keys(bundle), ...assets, "index.html", "package.json", "VT323-LICENSE.txt"])].sort();
            const source = readFileSync("sw.js","utf8");
            const hash = createHash("sha256").update(source).update(JSON.stringify(files));
            for (const file of files) hash.update(readFileSync(dir + "/" + file));
            const version = hash.digest("hex").slice(0,20);
            writeFileSync(dir + "/sw.js", source.replace("__VERSION__",version)
                .replace("__PRECACHE__",JSON.stringify(files)));
        }
    }]
});
