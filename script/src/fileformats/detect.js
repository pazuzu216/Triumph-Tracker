import {FILETYPE, SETTINGS} from "../enum.js";
import ProTracker from "./protracker.js";
import {modChannels,oldLayout} from "./modLayout.js";
import FastTracker from "./fasttracker.js";
import ScreamTracker from "./screamtracker.js";

let FileDetector = function(){
	let me = {};

	let fileType = {
		unknown: {name: "UNKNOWN",type: FILETYPE.unknown},
		unsupported: {name: "UNSUPPORTED",type: FILETYPE.unknown},
		mod_ProTracker: {name: "PROTRACKER", isMod: true, type: FILETYPE.module, loader: function(){return ProTracker()}},
		mod_FastTracker: {name: "FASTTRACKER", isMod: true, type: FILETYPE.module, loader: function(){return FastTracker()}},
		mod_ScreamTracker: {name: "SCREAMTRACKER", isMod: true, type: FILETYPE.module, loader: function(){return ScreamTracker()}},
		xi_FastTracker: {name: "FASTTRACKER_XI", isInstrument: true, type: FILETYPE.instrument, loader: function(){return FastTracker()}},
		sample: {name: "SAMPLE",isSample:true, type: FILETYPE.sample},
		zip: {name: "ZIP"},
		gzip: {name: "GZIP"},
		playlist: {name: "PLAYLIST", type: FILETYPE.playlist}
	};

	me.detect = function(file,name){
		let length = file.length;
		let id = "";
		name = name||"";

		if (/\.(raw|sample|8svx|iff)$/i.test(name)) return fileType.sample;
		if (length < 2) return /^mod\.|\.mod$/i.test(name) ? fileType.unsupported : fileType.sample;
		if (name.endsWith(".pls"))return fileType.playlist;
		if (name.endsWith(".m3u"))return fileType.playlist;


		if (name.endsWith(".json")){
			try {
				let json = JSON.parse(file.toString());
				if (json.modules) return fileType.playlist;
			}catch (e){
				// not a json file
			}
			return fileType.unknown;
		}

		id = file.readString(21,0);
		if (id === "Extended Instrument: "){
			return SETTINGS.enableXIInstruments ? fileType.xi_FastTracker : fileType.unsupported;
		}
		if (!SETTINGS.enableAIFFImport && id.startsWith("FORM")) {
			const subtype = file.readString(4, 8);
			if (subtype === "AIFF" || subtype === "AIFC") return fileType.unsupported;
		}
		if (id.startsWith("Extended Module: ")){
			return fileType.mod_FastTracker;
		}

		if (length>48){
			id = file.readString(4,44);
			if (id === "SCRM") return fileType.mod_ScreamTracker;
		}


		if (length>=1084){
			id = file.readString(4,1080); // M.K.
		}
		if (!SETTINGS.gateDebugLogging) console.log("Format ID: " + id);

		if (modChannels(id)) return fileType.mod_ProTracker;
        if (id==="FLT8") return fileType.unsupported;

        let ext = "";
		if (name && name.indexOf(".")>0) ext = name.split(".").pop();
		ext = ext.toLowerCase();

		if (ext === "wav") return fileType.sample;
		if (ext === "mp3") return fileType.sample;
		if (ext === "iff") return fileType.sample;
		if (ext === "aif") return SETTINGS.enableAIFFImport ? fileType.sample : fileType.unsupported;
		if (ext === "aiff") return SETTINGS.enableAIFFImport ? fileType.sample : fileType.unsupported;
		if (ext === "flac") return fileType.sample;
		if (ext === "ogg") return fileType.sample;
		if (ext === "opus") return fileType.sample;
		if (ext === "zip") return fileType.zip;

		let zipId = file.readString(2,0);
		if (zipId === "PK") return fileType.zip;

		let gzipId = file.readBytes(2,0);
		if (gzipId[0] === 0x1f && gzipId[1] === 0x8b) return fileType.gzip;
		

		if (/^mod\.|\.mod$/i.test(name)){
            return oldLayout(file.buffer) ? fileType.mod_ProTracker : fileType.unsupported;
        }
        if (name.includes(".") && oldLayout(file.buffer)) return fileType.mod_ProTracker;
        // fallback to sample
		return fileType.sample;

	};

	return me;
}();

export default FileDetector;
