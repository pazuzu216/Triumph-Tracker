import Storage from "./storage.js";
import {trackerUIs,classicDefaults, vuStyles, SETTINGS, STEREOSEPARATION, EVENT, COMMAND} from "./enum.js";
import Audio from "./audio.js";
import Layout from "./ui/app/layout.js";
import EventBus from "./eventBus.js";

var Settings = (function(){
	var me = {};
	var isApplyingUI = false;
	const layoutKeys = ["showSideBar", "showAppPanel", "showPiano", "patternViewMode"];
	// Source configuration flags must not be overridden by saved user preferences.
	const featureKeys = ["enableHorizontalView", "enableWideLayout", "enableAdvancedSampleEditor", "enableXIInstruments", "enableAIFFImport", "enableRememberLayout", "enableMinMaxScopes", "gateDebugLogging"];

	me.readSettings = function(){
		var settings = Storage.get("triumphEvolutionSettings");
		try {
			settings = JSON.parse(settings);
		} catch (e) {
			settings = undefined;
		}
		me.set(settings);
		setTimeout(function(){
			me.applyUIState();
		}, 50);
	};

	me.saveSettings = function(){
		if (isApplyingUI) return;
		var UI = window.UI;
		var settings = {
			vubars: SETTINGS.vubars,
			stereoSeparation: SETTINGS.stereoSeparation,
            pt23Loops: SETTINGS.pt23Loops,
            classicVU: SETTINGS.classicVU,
            classicPalette: SETTINGS.classicPalette,
            amigaKeys: SETTINGS.amigaKeys,
            ...Object.fromEntries(Object.keys(classicDefaults()).map(key=>[key,SETTINGS[key]])),
			dropboxMode: SETTINGS.dropboxMode,
			skipFrame: (UI && UI.getSkipFrame) ? UI.getSkipFrame() : 1,
			midi: SETTINGS.midi,
			highDPI: SETTINGS.highDPI,
			showKey: SETTINGS.showKey,
			showMidi: SETTINGS.showMidi,
			useTooltip: SETTINGS.useTooltip,
			playFrom: SETTINGS.playFrom,
			showSideBar: SETTINGS.showSideBar,
			showAppPanel: SETTINGS.showAppPanel,
			showPiano: SETTINGS.showPiano,
			patternViewMode: SETTINGS.patternViewMode
		};
		if (!SETTINGS.enableRememberLayout) {
			layoutKeys.forEach(key => delete settings[key]);
		}
		Storage.set("triumphEvolutionSettings",JSON.stringify(settings));
	};

	me.reset = function(){
		// reset default Settings;
		setDefaults();
		me.saveSettings();
	};
	
	me.set = function(settings){
		setDefaults();
		
		if (!settings) return;
		for (var key in settings){
			if (featureKeys.includes(key)) continue;
			if (!SETTINGS.enableRememberLayout && layoutKeys.includes(key)) continue;
			if (SETTINGS.hasOwnProperty(key) && settings.hasOwnProperty(key)){
				SETTINGS[key] = settings[key];
				if (key === "skipFrame"){
					var value = parseInt(SETTINGS[key],10);
					if (!isNaN(value) && window.UI && window.UI.skipFrame) window.UI.skipFrame(value);
				}
			}
		}

		const defaults=classicDefaults();
        for(const k of ["fourthOctave","clipMix","midiTransport","advancedSplit","transDel","recordSong","transposeSample","vblank","flatNotes","blankZero","amigaFilter","classicSpectrum","classicPixels","classicPointer","classicPaint","diskSound","diskLight","useRoute"])
            if(typeof SETTINGS[k]!=="boolean") SETTINGS[k]=defaults[k];
        if(!Array.isArray(SETTINGS.classicInk)||SETTINGS.classicInk.length!==8||
            !SETTINGS.classicInk.every(c=>typeof c==="string" && /^#[0-9a-f]{6}$/i.test(c))) SETTINGS.classicInk=defaults.classicInk;
        if(!Array.isArray(SETTINGS.multiRoute)||SETTINGS.multiRoute.length!==4||
            !SETTINGS.multiRoute.every(n=>Number.isInteger(n)&&n>=1&&n<=4)) SETTINGS.multiRoute=defaults.multiRoute;
        if(!vuStyles.includes(SETTINGS.vuStyle)) SETTINGS.vuStyle=defaults.vuStyle;
        for(const [key,min,max] of [["metroRows",1,64],["metroChannel",0,4]])
            if(!Number.isInteger(SETTINGS[key])||SETTINGS[key]<min||SETTINGS[key]>max) SETTINGS[key]=defaults[key];
        for(const k of ["splitPoints","splitTones"]){
            const values=SETTINGS[k];
            if(!Array.isArray(values)||values.length!==4||values.some((v,i)=>!Number.isInteger(v)||v<13||v>48||
                (k==="splitPoints" && i && v<=values[i-1]))) SETTINGS[k]=defaults[k];
        }
        for(const k of ["repeatDelay","repeatInterval"])
            if(!Number.isInteger(SETTINGS[k])||SETTINGS[k]<40||SETTINGS[k]>1000) SETTINGS[k]=defaults[k];
        const spectrum=SETTINGS.spectrumColors;
        if(!Array.isArray(spectrum)||spectrum.length!==5||!spectrum.every(c=>typeof c==="string" && /^#[0-9a-f]{6}$/i.test(c)))
            SETTINGS.spectrumColors=defaults.spectrumColors;
        const colors=SETTINGS.vuColors;
        if(!Array.isArray(colors)||colors.length!==5||!colors.every(v=>typeof v==="string" && /^#[0-9a-f]{6}$/i.test(v)))
            SETTINGS.vuColors=defaults.vuColors;
        const validTen=(items,valid)=>Array.isArray(items)&&items.length===10&&items.every(valid);
        if(!validTen(SETTINGS.fxMacros,v=>typeof v==="string" && /^(?:[0-9A-F]{3})?$/.test(v))) SETTINGS.fxMacros=defaults.fxMacros;
        if(!validTen(SETTINGS.padMap,p=>Array.isArray(p)&&p.length===2&&p.every(Number.isInteger)
            &&p[0]>=1&&p[0]<=31&&p[1]>=13&&p[1]<=48)) SETTINGS.padMap=defaults.padMap;
        for(const key of ["padPreview","drumPad","countIn","classicClick"]) if(typeof SETTINGS[key]!=="boolean") SETTINGS[key]=false;
        if(!Number.isInteger(SETTINGS.midiChannel) || SETTINGS.midiChannel<0 || SETTINGS.midiChannel>16) SETTINGS.midiChannel=0;
        if(![0,512,1024,2048].includes(SETTINGS.chipKiB)) SETTINGS.chipKiB=0;
        // Early profiles stored "off" even when the user never touched VU.
        if(settings.soundVUConfigured!==true) SETTINGS.soundVU=defaults.soundVU;
        SETTINGS.soundVUConfigured=true;
        for(const k of ["soundVU","noiseVU","starVU"])
            if(!["track","off"].includes(SETTINGS[k]))SETTINGS[k]=defaults[k];
        for(const key of ["trackerUI","keyboardProfile"]){
            if(["Soundtracker 1.21","Soundtracker 2.2 D.O.C."].includes(SETTINGS[key])) SETTINGS[key]=trackerUIs[1];
            if(SETTINGS[key]==="NoiseTracker 2.0") SETTINGS[key]=trackerUIs[2];
            if(SETTINGS[key]==="StarTrekker 1.3") SETTINGS[key]=trackerUIs[3];
        }
        if(!trackerUIs.includes(SETTINGS.trackerUI)) SETTINGS.trackerUI=defaults.trackerUI;
        if(SETTINGS.keyboardProfile==="Triumph RC3") SETTINGS.keyboardProfile="Triumph";
        if(![...trackerUIs,"Triumph"].includes(SETTINGS.keyboardProfile)) SETTINGS.keyboardProfile=defaults.keyboardProfile;
        if(typeof SETTINGS.followTrackerUI!=="boolean" || ("keyboardProfile" in settings && !("followTrackerUI" in settings)))
            SETTINGS.followTrackerUI=SETTINGS.keyboardProfile!=="Triumph";
        if(SETTINGS.followTrackerUI) SETTINGS.keyboardProfile=SETTINGS.trackerUI;
        if(![0,1,2,3,4,5,6,7,8,9,16].includes(SETTINGS.editStep)) SETTINGS.editStep=1;
        if(![0,1,2,4,8,16].includes(SETTINGS.recordGrid)) SETTINGS.recordGrid=0;

        if (!SETTINGS.enableHorizontalView) SETTINGS.patternViewMode = "vertical";

		if (typeof SETTINGS.showSideBar !== "undefined") {
			Layout.hasSideBar = !!SETTINGS.showSideBar;
		}

		if (SETTINGS.stereoSeparation){
			Audio.setStereoSeparation(SETTINGS.stereoSeparation);
		}
		if (SETTINGS.highDPI && window.UI && window.UI.scaleToDevicePixelRatio){
			window.UI.scaleToDevicePixelRatio(SETTINGS.highDPI);
		}
	};

	me.applyUIState = function(){
		if (!SETTINGS.enableRememberLayout) return;
		isApplyingUI = true;

		if (!SETTINGS.enableHorizontalView) SETTINGS.patternViewMode = "vertical";

		if (typeof SETTINGS.showSideBar !== "undefined") {
			Layout.hasSideBar = !!SETTINGS.showSideBar;
			EventBus.trigger(EVENT.appLayoutChanged);
		}

		const UI = window.UI;

		if (UI && UI.mainPanel && UI.mainPanel._appPanel) {
			const appPanelVisible = UI.mainPanel._appPanel.isVisible();
			if (SETTINGS.showAppPanel === false && appPanelVisible) {
				UI.mainPanel._appPanel.hide();
				UI.mainPanel.onResize();
			} else if (SETTINGS.showAppPanel === true && !appPanelVisible) {
				UI.mainPanel._appPanel.show();
				UI.mainPanel.onResize();
			}
		}

		if (UI && UI.mainPanel && UI.mainPanel._pianoPanel) {
			const pianoVisible = UI.mainPanel._pianoPanel.isVisible();
			if (SETTINGS.showPiano === true && !pianoVisible) {
				EventBus.trigger(EVENT.toggleView, "piano");
			} else if (SETTINGS.showPiano === false && pianoVisible) {
				EventBus.trigger(EVENT.toggleView, "piano");
			}
		}

		if (SETTINGS.enableHorizontalView && SETTINGS.patternViewMode === "horizontal") {
			EventBus.trigger(EVENT.showView, "multitrack");
		} else if (SETTINGS.patternViewMode === "vertical") {
			EventBus.trigger(EVENT.showView, "main");
		}

		isApplyingUI = false;
	};

	function setDefaults(){
		SETTINGS.vubars = "colour";
		SETTINGS.stereoSeparation = STEREOSEPARATION.BALANCED;
        SETTINGS.pt23Loops = false;
        SETTINGS.classicVU = "track";
        SETTINGS.classicPalette = false;
        SETTINGS.amigaKeys = true;
        Object.assign(SETTINGS,classicDefaults());
		SETTINGS.dropboxMode = "rename";
		SETTINGS.skipFrame = 1;
		SETTINGS.canvasId = "canvas";
		SETTINGS.midi = "disabled";
		if (window.UI && window.UI.skipFrame) window.UI.skipFrame(SETTINGS.skipFrame);
		SETTINGS.highDPI = false;
		SETTINGS.showKey = false;
		SETTINGS.showMidi = false;
		SETTINGS.playFrom = "start";
		SETTINGS.showSideBar = false;
		SETTINGS.showAppPanel = true;
		SETTINGS.showPiano = false;
		SETTINGS.patternViewMode = "vertical";
	}

	EventBus.on(EVENT.appLayoutChanged, () => {
		if (isApplyingUI || !SETTINGS.enableRememberLayout) return;
		if (typeof Layout.hasSideBar !== "undefined") {
			SETTINGS.showSideBar = Layout.hasSideBar;
			me.saveSettings();
		}
	});

	EventBus.on(COMMAND.toggleAppPanel, () => {
		if (isApplyingUI || !SETTINGS.enableRememberLayout) return;
		setTimeout(() => {
			const UI = window.UI;
			if (UI && UI.mainPanel && UI.mainPanel._appPanel) {
				SETTINGS.showAppPanel = UI.mainPanel._appPanel.isVisible();
				me.saveSettings();
			}
		}, 10);
	});

	EventBus.on(EVENT.toggleView, view => {
		if (isApplyingUI || !SETTINGS.enableRememberLayout) return;
		const UI = window.UI;
		if (view === "piano" && UI && UI.mainPanel && UI.mainPanel._pianoPanel) {
			SETTINGS.showPiano = UI.mainPanel._pianoPanel.isVisible();
			me.saveSettings();
		}
	});

	EventBus.on(EVENT.showView, view => {
		if (isApplyingUI || !SETTINGS.enableRememberLayout) return;
		if (view === "multitrack" && !SETTINGS.enableHorizontalView) return;
		if (view === "multitrack") {
			SETTINGS.patternViewMode = "horizontal";
			me.saveSettings();
		} else if (view === "main") {
			SETTINGS.patternViewMode = "vertical";
			me.saveSettings();
		}
	});

	return me;
})();

export default Settings;
