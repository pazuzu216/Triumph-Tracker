// Pass mono input to the editor without sending it to the speakers.
class SampleCapture extends AudioWorkletProcessor {
    process(inputs){
        const samples=inputs[0]?.[0];
        if(samples?.length) this.port.postMessage(samples);
        return true;
    }
}
registerProcessor("triumph-capture",SampleCapture);
