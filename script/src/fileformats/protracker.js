import {modLayout,modChannels,signature} from "./modLayout.js";
import Tracker from "../tracker.js";
import {EVENT, LOOPTYPE, SETTINGS, TRACKERMODE} from "../enum.js";
import Instrument from "../models/instrument.js";
import Note from "../models/note.js";
import EventBus from "../eventBus.js";
import {BinaryStream} from "../filesystem.js";
import {writeModPcm} from "./modPcm.js";

var ProTracker = function(){
	var me = {};

	// Preflight before changing playback, mode or the active instrument bank.
    me.validate = function(file){
        const {buffer,offset}=modLayout(file.buffer);
        const view=new DataView(buffer);
        for (let i = 0; i < 31; i++) {
            const pos = 20 + i * 30;
            const size = view.getUint16(pos + 22);
            const start = view.getUint16(pos + 26);
            const length = view.getUint16(pos + 28);
            if (length > 1 && start + length > size) throw new Error("Invalid loop in sample " + (i+1));
            if (view.getUint8(pos + 25) > 64) throw new Error("Invalid sample volume");

        }
        return offset;
    };

    function sampleHeader(file){
        const name=file.readString(22);
        const size=file.readWord()*2;
        const fine=file.readUbyte() & 15;
        const volume=file.readUbyte();
        const start=file.readWord()*2, length=file.readWord()*2;
        return {name,size,finetune:fine>7 ? fine-16 : fine,volume,
            loop:{enabled:length>2,start,length,type:LOOPTYPE.FORWARD}};
    }

    // Read the original PCM without creating a song or touching tracker state.
    me.samples = function(buffer,allowEmpty=false){
        const channels=modChannels(signature(buffer));
        if(channels && channels!==4) throw Error("Choose a four-channel ProTracker MOD.");
        buffer=modLayout(buffer).buffer;
        const file=new BinaryStream(buffer,true);
        let offset=me.validate(file);
        file.goto(20);
        const sounds=[];
        for (let slot=1;slot<=31;slot++){
            const {name,size,finetune,volume,loop}=sampleHeader(file);
            if (!size) continue;
            const pcm=new Int8Array(buffer,offset,size);
            offset+=size;
            if (!loop.enabled) loop.start=0;
            const number=slot.toString(16).padStart(2,"0").toUpperCase();
            const label=name.trim() || "Sample "+number;
            sounds.push({number,name:label,size,
                capture:()=>({name:name.trim()?name:label,volume,finetune,loop,originalSampleRate:0,
                    data:Array.from(pcm,value=>value/128)})});
        }
        if (!allowEmpty && !sounds.length) throw new Error("No samples in this MOD.");
        return sounds;
    };

    // Seed Bank reopens its exported MOD without changing the editor.
    // Preserve the stored sample lengths even when playback unrolls loops.
    me.preview = function(buffer){
        const file=new BinaryStream(buffer,true);
        me.validate(file);
        if(modChannels(signature(buffer))!==4)throw Error("Expected a four-channel MOD");
        return read(file,true);
    };
    me.load = file=>read(file,false);
    function read(file,detached){
        const layout=modLayout(file.buffer);
        if(layout.buffer!==file.buffer) file=new BinaryStream(layout.buffer,true);

        if(!detached){
            Tracker.setTrackerMode(TRACKERMODE.PROTRACKER,true);
            Tracker.useLinearFrequency = false;
            Tracker.clearInstruments(31);
        }
        const bank=[null];

		var song = {
			patterns:[],
			restartPosition: 1
		};

		var patternLength = 64;
		var instrumentCount = 31;
		const channelCount = layout.channels;


		//see https://www.aes.id.au/modformat.html

		if(layout.tail) song.modTail=new Uint8Array(layout.buffer.slice(-layout.tail));
        song.typeId = file.readString(4,1080);
		song.title = file.readString(20,0);

		song.channels = channelCount;

		var sampleDataOffset = 0;
		for (i = 1; i <= instrumentCount; ++i) {
			const header=sampleHeader(file);
            var instrument = Instrument();
            instrument.name=header.name;
            instrument.sample.length=instrument.sample.realLen=header.size;
            instrument.setFineTune(header.finetune);
            instrument.sample.volume=header.volume;
            instrument.sample.loop=header.loop;
            // Zero and one word both mean no loop. Keep the original encoding.
            if (!header.loop.length) header.loop.modZeroLength=true;

            instrument.pointer = sampleDataOffset;
			sampleDataOffset += instrument.sample.length;
			instrument.setSampleIndex(0);
            if(detached)bank.push(instrument);
            else Tracker.setInstrument(i,instrument);

			
		}
		song.instruments = detached?bank:Tracker.getInstruments();


		file.goto(950);
		song.length = file.readUbyte();
        // Older trackers used this byte differently. It is not a playback index.
        song.modRestartByte=file.readUbyte();

		var patternTable = [];
		var highestPattern = 0;
		for (var i = 0; i < 128; ++i) {
			patternTable[i] = file.readUbyte();
			if (patternTable[i] > highestPattern) highestPattern = patternTable[i];
		}
		song.patternTable = patternTable;

		file.goto(1084);

		// pattern data

		for (i = 0; i <= highestPattern; ++i) {

			var patternData = [];

			for (var step = 0; step<patternLength; step++){
				var row = [];
				var channel;
				for (channel = 0; channel < channelCount; channel++){
					var note = Note();
					var trackStepInfo = file.readUint();

					note.setPeriod((trackStepInfo >> 16) & 0x0fff);
					note.effect = (trackStepInfo >>  8) & 0x0f;
					note.instrument = (trackStepInfo >> 24) & 0xf0 | (trackStepInfo >> 12) & 0x0f;
					note.param  = trackStepInfo & 0xff;

					row.push(note);
				}

				// fill with empty data for other channels
				// TODO: not needed anymore ?
				for (channel = channelCount; channel < (detached?channelCount:Tracker.getTrackCount()); channel++){
					row.push(Note())
				}


				patternData.push(row);
			}
			song.patterns.push(patternData);

			//file.jump(1024);
		}

		var instrumentContainer = [];

		for(i=1; i <= instrumentCount; i++) {
			instrument = detached?bank[i]:Tracker.getInstrument(i);
			if (instrument){
				if (!detached && !SETTINGS.gateDebugLogging) console.log(
					"Reading sample from 0x" + file.index + " with length of " + instrument.sample.length + " bytes and repeat length of " + instrument.sample.loop.length);


				var sampleEnd = instrument.sample.length;

				if (!detached && instrument.sample.loop.length>2 && SETTINGS.unrollShortLoops && instrument.sample.loop.length<1000){
					// cut off trailing bytes for short looping samples
					sampleEnd = Math.min(sampleEnd,instrument.sample.loop.start + instrument.sample.loop.length);
					instrument.sample.length = sampleEnd;
				}

				// The header was preflighted. Decode a whole PCM region instead of
				// calling BinaryStream and growing an array for every sample byte.
				const pcm = new Int8Array(file.buffer,file.index,sampleEnd);
				const data = new Array(sampleEnd);
				for (let j=0; j<sampleEnd; j++) data[j]=pcm[j]/128;
				instrument.sample.data=data;
				file.index+=instrument.sample.realLen;

				// unroll short loops?
				// web audio loop start/end is in seconds
				// doesn't work that well with tiny loops

				if (!detached && (SETTINGS.unrollShortLoops || SETTINGS.unrollLoops) && instrument.sample.loop.length>2){

					var loopCount = Math.ceil(40000 / instrument.sample.loop.length) + 1;

					if (!SETTINGS.unrollLoops) loopCount = 0;

					var resetLoopNumbers = false;
					var loopLength = 0;
					if (SETTINGS.unrollShortLoops && instrument.sample.loop.length<1600){

						loopCount = Math.floor(1000/instrument.sample.loop.length);
						resetLoopNumbers = true;
					}

					for (var l=0;l<loopCount;l++){
						var start = instrument.sample.loop.start;
						var end = start + instrument.sample.loop.length;
						for (let j=start; j<end; j++){
							instrument.sample.data.push(instrument.sample.data[j]);
						}
						loopLength += instrument.sample.loop.length;
					}

					if (resetLoopNumbers && loopLength){
						instrument.sample.loop.length += loopLength;
						instrument.sample.length += loopLength;
					}
				}

				instrumentContainer.push({label: i + " " + instrument.name, data: i});
			}
		}
        if(!detached)EventBus.trigger(EVENT.instrumentListChange,instrumentContainer);

		return song;
	};

	//<!--
	me.write = function(next, {internal = false, allowExtended = false, deferPCM = false, preview} = {}){

		var song = preview?.song || Tracker.getSong();
		var instruments = preview?.instruments || Tracker.getInstruments();
		var trackCount = Tracker.getTrackCount();
		var patternLength = Tracker.getPatternLength();

		// get filesize

		var fileSize = 20 + (31*30) + 1 + 1 + 128 + 4;

		var highestPattern = 0;
		for (var i = 0;i<128;i++){
			var p = song.patternTable[i] || 0;
			highestPattern = Math.max(highestPattern,p);
		}

		fileSize += ((highestPattern+1)* (trackCount * 256));

        if (patternLength !== 64 || song.length < 1 || song.length > 128 ||
            highestPattern >= (trackCount === 4 ? 100 : 128)) throw new Error("Invalid MOD dimensions");
        const samples = [];
        for (let i = 1; i <= 31; i++) {
            const sample = instruments[i]?.samples[0];
            if (!sample) continue;
            const size = sample.length + (sample.length & 1);
            if (size > 131070 || sample.length > sample.data.length)
                throw new Error("Invalid or oversized sample " + i);
            const {enabled, start, length} = sample.loop;
            if (enabled && (start < 0 || length < 4 || start + length > sample.length ||
                start % 2 || length % 2)) throw new Error("MOD loops need even byte offsets and lengths in sample " + i);
            samples[i] = {...sample, size};
            fileSize += size;
        }
        // Let interactive callers obtain consent without making snapshots asynchronous.
        if (!internal && !allowExtended && samples.some(s => s.size > 65534))
            return {requiresExtended:true};

		const tail=song.modTail?.length || 0;
        var arrayBuffer = new ArrayBuffer(fileSize+tail);
        if(tail) new Uint8Array(arrayBuffer,fileSize).set(song.modTail);
		var file = new BinaryStream(arrayBuffer,true);

		// write title
		file.writeStringSection(song.title,20);

		// write instrument data
        for (i = 1; i <= 31; i++) {
            const sample = samples[i];
            if (!sample) {
                file.clear(30);
                continue;
            }
            file.writeStringSection(instruments[i].name,22);
            file.writeWord(sample.size / 2);
            file.writeUByte(sample.finetune & 15);
            file.writeUByte(sample.volume);
            file.writeWord(sample.loop.enabled ? sample.loop.start / 2 : 0);
            const noLoop=sample.loop.modZeroLength && !sample.loop.length ? 0 : 1;
            file.writeWord(sample.loop.enabled ? sample.loop.length / 2 : noLoop);
        }

		file.writeUByte(song.length);
        file.writeUByte(song.modRestartByte ?? 127);

		// patternPos
		for (i = 0;i<128;i++){
			var p = song.patternTable[i] || 0;
			file.writeUByte(p);
		}

		const original = modChannels(song.typeId)===4 ? song.typeId : "M.K.";
        file.writeString(trackCount === 4 ? (highestPattern < 64 ? original : "M!K!") : trackCount < 10 ? trackCount + "CHN" : trackCount + "CH");

		// pattern Data

		for (i=0;i<=highestPattern;i++){

			var patternData = song.patterns[i];

			// TODO - should be patternLength of pattern;
			for (var step = 0; step<patternLength; step++){
				var row = patternData && patternData[step];
				for (var channel = 0; channel < trackCount; channel++){
					var trackStep = row && row[channel];
					if (trackStep){
						// Preserve the full split byte even for slots flagged by MOD
						// Doctor. No instrument bits may carry into the period.
						const uIndex = trackStep.instrument & 0xf0;
						const lIndex = trackStep.instrument & 15;

						var v = (uIndex << 24) + (trackStep.period << 16) + (lIndex << 12) + (trackStep.effect << 8) + trackStep.param;
						file.writeUint(v);
					}else{
						file.writeUint(0);
					}

				}
			}
		}

        if (deferPCM) return {buffer:arrayBuffer,offset:file.index,samples,tail};
        file.index=writeModPcm(arrayBuffer,file.index,samples,tail);

		if (next) next(file);
	};
	//-->

	return me;
};

export default ProTracker;
