// RC v-prediction, DPM++ 3M SDE (eta=1). The log schedule has equal h.
// In production each non-overlapping Brownian increment is an independent normal.
export async function diffuse(seed,predict,fixture){
    let state=seed>>>0;
    function random(){
        let z=state=(state+0x6d2b79f5)>>>0;
        z=Math.imul(z^(z>>>15),z|1);
        z^=z+Math.imul(z^(z>>>7),z|61);
        return ((z^(z>>>14))>>>0)+.5;
    }
    const normal=()=>Math.sqrt(-2*Math.log(random()/2**32))*Math.cos(Math.PI*2*random()/2**32);
    const n=64*44, h=Math.log(500/.03)/74;
    const x=Float32Array.from({length:n},(_,j)=>500*(fixture?.noise[j]??normal()));
    const mix=-Math.expm1(-2*h),phi2=1-mix/(2*h),phi3=phi2/(2*h)-.5;
    let prev,older;
    for(let i=0;i<75;i++){
        const sigma=500*Math.exp(-i*h),scale=1/Math.hypot(sigma,1);
        const [pos,neg]=await predict(x.map(v=>v*scale),2*Math.atan(sigma)/Math.PI,i);
        const clean=x.map((v,j)=>v*scale*scale-sigma*scale*(neg[j]+7*(pos[j]-neg[j])));
        if(!clean.every(Number.isFinite))throw Error("Invalid DiT output at step "+(i+1));
        if(i===74)return clean;
        const amplitude=sigma*Math.exp(-h)*Math.sqrt(mix);
        for(let j=0;j<n;j++){
            const d=prev?clean[j]-prev[j]:0;
            const d2=older?(d-prev[j]+older[j])/2:0;
            x[j]+=mix*(clean[j]-x[j])+phi2*(d+d2)-phi3*d2+
                amplitude*(fixture?.increments[i*n+j]??normal());
        }
        older=prev;prev=clean;
    }
}
