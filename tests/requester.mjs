// Most integration tests exercise the action beyond a confirmation.
// Interact with the real form, including on pages reloaded offline.
export async function watchRequests(page,answer="accept",text){
    page.on("dialog",async dialog=>{
        await dialog.dismiss();
        if(dialog.type()!=="beforeunload")throw Error("Unexpected native dialog: "+dialog.message());
    });
    await page.addInitScript(({answer,text})=>{
        if(window.top!==window)return;
        window.requestPolicy={answer,text};
        new MutationObserver(records=>{
            for(const record of records)for(const node of record.addedNodes){
                if(node.id!=="pt-requester")continue;
                const {answer,text}=window.requestPolicy;
                if(answer==="manual")continue;
                if(node.dataset.kind==="input"&&text!=null)node.querySelector("input").value=text;
                const key=node.dataset.kind==="message"?"accept":answer;
                node.querySelector('[data-answer="'+key+'"]').click();
            }
        }).observe(document,{subtree:true,childList:true});
    },{answer,text});
}

export function requests(page,answer="manual",text){
    return page.evaluate(policy=>{window.requestPolicy=policy;},{answer,text});
}
