// based on https://github.com/Jam3/audiobuffer-to-wav/

export function pcm16(value){
	const s=Math.max(-1,Math.min(1,value));
	return Math.trunc(s<0 ? s*0x8000 : s*0x7FFF);
}

export function audioBufferToWav (buffer, opt) {
	opt = opt || {};

	var numChannels = buffer.numberOfChannels;
	var sampleRate = buffer.sampleRate;
	var format = opt.float32 ? 3 : 1;
	var bitDepth = format === 3 ? 32 : 16;


	// Interleave directly into the WAV to avoid a second full-size float buffer.
	const channels=Array.from({length:numChannels},(_,i)=>buffer.getChannelData(i));
	const sampleCount=channels[0].length*numChannels;
	var bytesPerSample = bitDepth / 8;
	var blockAlign = numChannels * bytesPerSample;

	var bufferLength = 44 + sampleCount * bytesPerSample;

	const output = new ArrayBuffer(bufferLength);
	var view = new DataView(output);

	/* RIFF identifier */
	writeString(view, 0, 'RIFF');
	/* RIFF chunk length */
	view.setUint32(4, 36 + sampleCount * bytesPerSample, true);
	/* RIFF type */
	writeString(view, 8, 'WAVE');
	/* format chunk identifier */
	writeString(view, 12, 'fmt ');
	/* format chunk length */
	view.setUint32(16, 16, true);
	/* sample format (raw) */
	view.setUint16(20, format, true);
	/* channel count */
	view.setUint16(22, numChannels, true);
	/* sample rate */
	view.setUint32(24, sampleRate, true);
	/* byte rate (sample rate * block align) */
	view.setUint32(28, sampleRate * blockAlign, true);
	/* block align (channel count * bytes per sample) */
	view.setUint16(32, blockAlign, true);
	/* bits per sample */
	view.setUint16(34, bitDepth, true);
	/* data chunk identifier */
	writeString(view, 36, 'data');
	/* data chunk length */
	view.setUint32(40, sampleCount * bytesPerSample, true);

	let offset=44;
	for (let i=0;i<channels[0].length;i++){
		for (let channel=0;channel<numChannels;channel++){
			const value=channels[channel][i];
			if (format===1){
				view.setInt16(offset,pcm16(value),true);
			} else view.setFloat32(offset,value,true);
			offset+=bytesPerSample;
		}
	}

	function writeString (view, offset, string) {
		for (var i = 0; i < string.length; i++) {
			view.setUint8(offset + i, string.charCodeAt(i))
		}
	}

	return output;
}
