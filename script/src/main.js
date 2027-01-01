import {renderSong} from "./audio/songWav.js";
import {registerApp} from "./install.js";
import {mountClassic} from "./ui/classic.js";
import {SETTINGS} from "./enum.js";
import Tracker from "./tracker.js";
import Audio from "./audio.js";
import UI from "./ui/ui.js"
import Host from "./host.js";
import Settings from "./settings.js";
import App from "./app.js";
import Editor from "./editor.js";
import ModalDialog from "./ui/components/modalDialog.js";

var Main = function(){
    var me = {};

    me.init = function(){
        if (!SETTINGS.gateDebugLogging) console.log("initialising");
        Host.init();
        Tracker.init();
        Audio.init();

        //UI.startMeasure();
        UI.init(function(){
            window.focus();
            me.isBrowserSupported = Audio.context && window.requestAnimationFrame;
            if (!me.isBrowserSupported){
                console.error("Browser not supported");
                var dialog = new ModalDialog();
                dialog.width = UI.mainPanel.width;
                dialog.height = UI.mainPanel.height;
                dialog.top = 0;
                dialog.left = 0;
                dialog.ok = true;
                dialog.onDown = function(){window.location.href="https://www.google.com/chrome/"};
                dialog.setText("Sorry//Your browser does not support WebAudio//Supported browsers are/Chrome,Firefox,Safari and Edge");
    
                UI.setModalElement(dialog);
            }else{
                Settings.readSettings();
                //if (debug) UI.measure("Read & Apply Settings");
                App.init();
                Host.signalReady();
                Editor.loadInitialFile();
                mountClassic();
                if (import.meta.env.PROD) registerApp();
                //if (debug) UI.endMeasure();
            }
        });


    };

    return me;
}();

// Installers can inspect the document in a hidden, zero-size window.
// Initialise the canvas and audio only when a usable viewport is available.
function start(){
    if (document.hidden || !window.innerWidth || !window.innerHeight) return;
    document.removeEventListener("visibilitychange",start);
    window.removeEventListener("resize",start);
    Main.init();
}
if (window.frameElement?.hasAttribute("data-wav-renderer")){
    window.renderSong=renderSong;
} else {
    document.addEventListener("visibilitychange",start);
    window.addEventListener("resize",start);
    start();
}
