// Byte-level BPE using the vocabulary and merge ranks stored in YuE2.
export function makeTokenizer(tokens,merges){
    const ranks=new Map(merges.map((s,i)=>[s,i]));
    const ids=new Map(tokens.map((s,i)=>[s,i]));
    let next=256;
    const glyphs=Array.from({length:256},(_,n)=>String.fromCharCode(n>=33&&n<=126||n>=161&&n<=172||n>=174?n:next++));
    const bytes=new Map(glyphs.map((s,i)=>[s,i]));
    const decoder=new TextDecoder();
    const header="X:1\nT:\nM:4/4\n";
    function encode(style){
        const text="Generate a chord-annotated ABC transcription, then generate music with codec tokens from the given conditions.\n[Tags]\n"+style.normalize("NFC")+"\n[Lyrics]\n\n";
        return [151643,...encodeText(text),151847];
    }
    function encodeText(text){
        const chunks=text.match(/'(?:s|t|re|ve|m|ll|d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu);
        const result=[];
        for(const piece of chunks){
            const parts=Array.from(new TextEncoder().encode(piece),b=>glyphs[b]);
            while(parts.length>1){
                let best=Infinity,index;
                for(let i=0;i+1<parts.length;i++){
                    const rank=ranks.get(parts[i]+" "+parts[i+1]);
                    if(rank<best){best=rank;index=i;}
                }
                if(index===undefined)break;
                parts.splice(index,2,parts[index]+parts[index+1]);
            }
            for(const part of parts)result.push(ids.get(part));
        }
        return result;
    }
    return {encode,encodeText,header,prefix:encodeText(header),decode:id=>decoder.decode(Uint8Array.from(tokens[id],c=>bytes.get(c)))};
}

export const profiles={Strict:[.55,20,.85],Balanced:[.7,30,.9],Creative:[.85,45,.94],Experimental:[1,60,.97]};
function sample(scores,random,history,[temperature,k,p]){
    let top=[];
    for(const id of new Set(history.slice(-100))) scores[id]*=scores[id]>0?1/1.005:1.005;
    for(let i=0;i<=151643;i++){
        const id=i===151643?151848:i;
        if(id===151848&&history.length<32) continue;
        if(top.length===k && scores[id]<=scores[top[k-1]])continue;
        let j=top.length;
        while(j && scores[id]>scores[top[j-1]])j--;
        top.splice(j,0,id);
        if(top.length>k) top.pop();
    }
    if(!Number.isFinite(scores[top[0]])) throw Error("Invalid GPU prediction");
    const weights=top.map(id=>Math.exp((scores[id]-scores[top[0]])/temperature));
    let total=0,n=0,cut=p*weights.reduce((a,b)=>a+b);
    do{total+=weights[n++];}while(total<cut);
    let target=random*total;
    for(let i=0;i<n;i++)if((target-=weights[i])<=0)return top[i];
    return top[0];
}

export async function plan({step,tokenizer},style,seed,progress,signal,complete,prefix="",profile="Balanced",header=""){
    // Condition the model on a valid meter instead of hoping it follows the style tag.
    if(prefix && tokenizer.encode(style).length+tokenizer.encodeText(prefix).length>768){
        prefix=prefix.replace(/V: Vocal\n[^\n]*\nV: Ins\n[^\n]*\n(?=V: Vocal\n[^\n]+\nV: Ins)/,"");
    }
    const history=prefix?tokenizer.encodeText(prefix):header?tokenizer.encodeText(header):tokenizer.prefix.slice();
    const tokens=tokenizer.encode(style).concat(history),start=tokens.length-1;
    let abc=prefix?"":header||tokenizer.header;
    for(const _ of history) seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    if(prefix && start>768)return "";
    if(!prefix && start>384)throw Error("Shorten the description");
    for(let i=0;i<1024;i++){
        signal.throwIfAborted();
        const scores=await step(tokens[i],i,i>=start);
        if(!scores) continue;
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const id=sample(scores,seed/4294967296,history,profiles[profile]||profiles.Balanced);
        if(id===151848) break;
        history.push(id);
        tokens.push(id);
        const piece=tokenizer.decode(id);
        abc+=piece;
        if(!(history.length%8))progress("YuE2 / "+history.length+" tokens");
        if(/[|\n]/.test(piece) && complete(abc)) break;
    }
    return abc;
}
