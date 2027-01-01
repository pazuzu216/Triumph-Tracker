# Deploy Triumph Tracker 2.0

## Shared hosting, FTP or SFTP

1. Download [Triumph-Tracker-2.0-server.zip](https://github.com/pazuzu216/Triumph-Tracker/releases/download/v2.0.0/Triumph-Tracker-2.0-server.zip) and the checksums from the [release](https://github.com/pazuzu216/Triumph-Tracker/releases/tag/v2.0.0). GitHub's automatic source downloads require a build.
2. Compare the SHA-256 value with `Get-FileHash .\Triumph-Tracker-2.0-server.zip` in PowerShell or `sha256sum Triumph-Tracker-2.0-server.zip` on Linux.
3. Extract locally. Transfer the **contents** to the web root or a folder such as `public_html/tracker/` with SFTP or binary FTP. Keep filename case, the skin folder, licenses, files starting with underscores, dev.html for audio rendering and package.json for version checks.
4. Use HTTPS and redirect /tracker to /tracker/. Set index.html as the default document. Exclude the directory from CMS fallback routes and automatic file rewriting. Missing files must return 404.
5. Visit the directory, play Help → Demo and wait for **Ready offline**. Install from the browser menu or Add to Home Screen. Close the app and test a new session offline.

The server only serves static files. No PHP, Node, Python, database or desktop helper is required. Opening index.html via file:// is unsupported. Optional models download to the user's browser. If you restrict connections, allow the selected providers and their download redirects, including Hugging Face. Allow same-origin scripts, frames, workers, WebAssembly and media blob URLs. Test the policy before enforcing it.

## Apache 2.4

With mod_dir, mod_mime, mod_headers and directory overrides enabled, use the following in the app directory. Otherwise ask the host to apply equivalent settings.

```apache
DirectoryIndex index.html
AddType application/javascript .js .mjs
AddType application/json .json
AddType application/wasm .wasm
AddType application/octet-stream .dat .bin
AddType font/woff2 .woff2
AddType font/ttf .ttf
<FilesMatch "^(sw\\.js|.*\\.html|.*\\.json)$">
    Header set Cache-Control "no-cache"
</FilesMatch>
```

## Nginx

In the HTTPS server block with the document root pointing to the parent of tracker, use a prefix location. Keep the standard mime.types include in the http block and verify the JavaScript, JSON and WASM types above.

```nginx
location = /tracker { return 301 /tracker/; }
location ^~ /tracker/ {
    index index.html;
    default_type application/octet-stream;
    try_files $uri $uri/ =404;
    add_header Cache-Control "no-cache";
}
```

For a root installation use / instead and remove the redirect. Serve .dat and .bin as binary files. The application decompresses the Foundation .dat payload itself. Do not label the stored bytes as HTTP Content-Encoding br.

## GitHub Pages

Select GitHub Actions as the Pages source. Use the tagged release workflow to deploy the contents of server/ as a Pages artifact. This preserves the double-underscore JavaScript file. The public site lives at [Triumph Tracker](https://pazuzu216.github.io/Triumph-Tracker/). Relative URLs and a directory-scoped service worker allow other project sites to coexist. Use a separate origin if you require browser storage isolation.

## Updates and rollback

Back up DH0 via Disk Op. and export important songs and samples. Keep a complete copy of the working website. Keep the same origin and installation directory. Browser storage does not travel with a deployment. Moving to a different domain requires exporting and restoring your files.

Use a full ZIP for new sites. The RC2 update ZIP applies only to the official **Evolution RC2** server package. Overlay it on a copy of that package. Upload versioned assets first, then HTML and **sw.js last**. Keep old hashed files while older sessions are active. Save work and close all windows when Update ready appears. Open latest.html online to inspect the new version. For rollback, redeploy the saved full build in the same order and reopen after all windows close. Avoid clearing site data.

## Troubleshooting and local build

- Blank page or missing features — check the browser network panel for 404s, incorrect MIME types, stale HTML and case differences.
- Offline setup fails — verify HTTPS, sw.js and every precached URL. Check free storage. Model downloads require additional space.
- No sound — click Play to activate browser audio and check Help's audio diagnostics.
- To build locally use the [README](README.md) commands. Upload server/ contents. The Vite development server does not install the production worker.
