export async function registerApp(){
    const info = document.querySelector("#offline");
    const install = document.querySelector("#install");
    info.hidden=false;
    info.textContent="Offline storage unavailable. Use HTTPS or localhost.";
    if (!navigator.serviceWorker || !window.isSecureContext) return;

    window.addEventListener("beforeinstallprompt",event=>{
        event.preventDefault();
        install.hidden=false;
        install.onclick=async()=>{
            install.hidden=true;
            await event.prompt();
        };
    });
    const ready="Ready offline. Install from your browser menu or Add to Home Screen.";
    function updateReady(){
        info.textContent="Update ready. Save your work, then close all Triumph windows to update. ";
        if(location.pathname.endsWith("/latest.html"))return;
        const link=document.createElement("a");
        link.href="./latest.html";
        link.textContent="Open latest in a new tab";
        link.target="_blank";
        link.rel="noopener";
        info.append(link);
    }
    info.textContent="Preparing offline files...";
    try {
        const registration=await navigator.serviceWorker.register("./sw.js",{updateViaCache:"none"});
        function watch(){
            const worker=registration.installing;
            if (!worker) return;
            worker.onstatechange=()=>{
                if (worker.state==="installed" && registration.active) updateReady();
                if (worker.state==="redundant" && !registration.active) info.textContent="Offline setup failed. Reopen online to retry.";
            };
        }
        registration.onupdatefound=watch;
        watch();
        await navigator.serviceWorker.ready;
        if(registration.waiting)updateReady();
        else info.textContent=ready;
    } catch {
        info.textContent="Offline setup failed. Reopen online to retry.";
    }
}
