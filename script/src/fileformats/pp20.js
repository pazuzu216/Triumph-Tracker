// PowerPacker reads the compressed bytes and fills the output backwards.
const magic=[80,80,50,48];
export const isPacked=bytes=>magic.every((v,i)=>bytes[i]===v);
export function unpackPP20(src){
    const end=src.length-4;
    const size=src[end]*65536+src[end+1]*256+src[end+2];
    const invalid=()=>{throw Error("Invalid or truncated PP20 file");};
    if(!isPacked(src)||end<12||end%4||!size||src[end+3]>31||
        src.slice(4,8).some(v=>v<9||v>15)) invalid();
    let bit=src[end+3],left=size;
    const out=new Uint8Array(size);
    function read(n){
        if(bit+n>(end-8)*8) invalid();
        let value=0;
        while(n--){
            value=value*2+((src[end-1-(bit>>3)]>>(bit&7))&1);
            bit++;
        }
        return value;
    }
    function extra(n){
        let total=0,part;
        do{
            part=read(n);
            total+=part;
            if(total>left) invalid();
        }while(part===(1<<n)-1);
        return total;
    }
    while(left){
        if(!read(1)){
            let raw=1+extra(2);
            if(raw>left) invalid();
            while(raw--) out[--left]=read(8);
            if(!left) break;
        }
        const mode=read(2);
        const distance=1+read(mode===3&&!read(1)?7:src[4+mode]);
        let length=mode+2+(mode===3?extra(3):0);
        if(length>left || distance>size-left) invalid();
        while(length--){left--;out[left]=out[left+distance];}
    }
    if((end-8)*8-bit>=32) invalid();
    return out;
}

export function packPP20(input){
    const bytes=new Uint8Array(input),n=bytes.length;
    if(!n || n>0xffffff) throw Error("PP20 needs 1 to 16777215 bytes");
    const widths=[9,10,11,12];
    const stream=new Uint8Array(Math.ceil(n*1.5)+16);
    let bits=0;
    function write(value,width){
        for(let i=width-1;i>=0;i--,bits++) stream[bits>>3]|=((value>>i)&1)<<(bits&7);
    }
    function count(n,width){
        const max=(1<<width)-1;
        while(n>=max){write(max,width);n-=max;}
        write(n,width);
    }
    const last=new Int32Array(65536);
    const pair=i=>bytes[i]*256+bytes[i-1];
    let stop=n-1;
    function literals(i){
        write(0,1);
        count(stop-i-1,2);
        while(stop>i) write(bytes[stop--],8);
    }
    for(let i=n-1;i>0;){
        const j=last[pair(i)],offset=j-i-1;
        let len=0;
        if(j && offset<4096){
            while(len<=i && bytes[i-len]===bytes[j-len]) len++;
        }
        const mode=Math.min(3,len-2);
        if(len<3 || offset>=1<<widths[mode]){
            last[pair(i)]=i;
            i--;
            continue;
        }
        if(stop>i) literals(i);else write(1,1);
        write(mode,2);
        if(mode===3) write(1,1);
        write(offset,widths[mode]);
        if(mode===3) count(len-5,3);
        stop=i-len;
        while(i>stop){if(i>0) last[pair(i)]=i;i--;}
    }
    if(stop>=0) literals(-1);
    const length=Math.ceil(bits/32)*4,pad=length*8-bits;
    const out=new Uint8Array(12+length);
    out.set([...magic,...widths]);
    for(let i=0;i<bits;i++){
        const pos=i+pad;
        out[7+length-(pos>>3)]|=((stream[i>>3]>>(i&7))&1)<<(pos&7);
    }
    out.set([n>>16,n>>8,n,pad],8+length);
    return out;
}
