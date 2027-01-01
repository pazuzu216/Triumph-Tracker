// Keep the original Cover draws under Creative so old Seed Bank takes
// replay exactly. Quality controls the number of draws independently.
export const defaultCreativity="Creative";
export const coverCreativity={
    Strict:{
        hint:"Short melodic ornaments and bass replies • keep the drum pattern",
        lead:.15,backing:.25,minLead:.04
    },
    Balanced:{
        hint:"Short melodic variations • vary part of the backing",
        lead:.32,backing:.5,minLead:.10
    },
    Creative:{
        hint:"Vary whole phrases • keep a bar of the theme in longer phrases",
        lead:1,backing:1,minLead:.18
    },
    Experimental:{
        hint:"Freer melodic lines and backing over the original chords",
        lead:1,backing:1,minLead:.18
    }
};

// Keep a connected musical answer. Prefer starting at an original
// attack and coming back to the theme by a small interval. Count the
// duration of every model note, even if it repeats the source pitch.
export function leadExcerpt(line,source,budget){
    let best,score=-Infinity;
    for(const [i,first] of line.entries()){
        let changed=0;
        const limit=first.at+budget;
        for(let j=i;j<line.length&&line[j].at<limit;j++){
            const n=line[j];
            if(j>i&&n.at>line[j-1].end+1)break;
            const end=Math.min(n.end,limit);
            for(let r=n.at;r<end;r++)if(source[r].pitch!==n.pitch)changed++;
            if(changed<2)continue;
            const attack=first.at===source[first.at].index;
            const leap=Math.abs((source[end]?.pitch??n.pitch)-n.pitch);
            const value=changed+(attack?.6:0)-leap*.08-(end<n.end?.5:0);
            if(value<=score)continue;
            score=value;
            best={line:[...line.slice(i,j),{...n,end}],changed};
        }
    }
    return best;
}

// Prefer a beat-aligned passage with usable bass movement, breaking
// ties in favour of an answer near the end of the phrase.
export function backingExcerpt(block,line,fraction){
    if(fraction===1)return {block,line};
    const width=Math.min(block.width,4);
    const length=Math.max(width,Math.round((block.end-block.start)*fraction/width)*width);
    let best,score=-1;
    for(let start=block.start;start<block.end;start+=width){
        const end=Math.min(block.end,start+length);
        const notes=line.filter(n=>n.at>=start&&n.at<end);
        const value=notes.reduce((v,n)=>v+(n.low?3:n.anchor||n.againstLead?0:1),0);
        if(!notes.length||value<score)continue;
        score=value;
        best={block:{...block,start,end},line:notes.map(n=>({...n,end:Math.min(end,n.end),
            low:n.low&&{...n.low,end:Math.min(end,n.low.end)}}))};
    }
    return best;
}
