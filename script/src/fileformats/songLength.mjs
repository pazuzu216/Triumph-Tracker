export function clockText(seconds){
    const n=Math.round(seconds);
    return String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
}

export function timedRows(value,bpm){
    const match=/^(\d{1,2}):([0-5]\d)$/.exec(value.trim());
    if(!match)throw Error("Enter mm:ss");
    const seconds=+match[1]*60+Number(match[2]);
    if(seconds===Math.round(96000/bpm))return 6400;
    const rows=Math.round(seconds*bpm/15);
    if(rows<1 || rows>6400)throw Error("Length 00:01 to "+clockText(96000/bpm));
    return rows;
}

// A D00 ends the position immediately after this row on a real Amiga.
export function finishAt(pattern,n,enabled,fade=true){
    if(n===64)return;
    const start=fade?Math.max(0,n-8):n;
    for(let r=start;r<n;r++){
        const cells=pattern[r];
        for(let c=0;c<4;c++){
            const cell=cells[c];
            if(!enabled[c] || cell.effect===15 || cell.effect===13)continue;
            if(r===start && cell.period)continue;
            if(r>start && n-start>=4){
                cell.index=cell.period=cell.instrument=0;
                cell.effect=10;
                cell.param=2;
            }
        }
    }
    const cells=pattern[n-1];
    const free=[2,3,1,0].find(i=>enabled[i] && ![11,13,15].includes(cells[i].effect));
    if(free===undefined)throw Error("Need a free channel for D00 / adjust length");
    cells[free].effect=13;
    cells[free].param=0;
    for(let r=n;r<64;r++)for(let c=0;c<4;c++)if(enabled[c])
        Object.assign(pattern[r][c],{index:0,period:0,instrument:0,effect:0,param:0});
}
