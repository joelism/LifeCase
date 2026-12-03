import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = new URL(worker, document.baseURI).href;

const pageLimit = 25;
const textLimit = 16_000;

export async function pdfEvidence(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  // No remote resources or form/JavaScript execution; read only the selected local bytes.
  const job = getDocument({data, enableXfa:false, useWorkerFetch:false, useWasm:false, disableFontFace:true, isEvalSupported:false});
  const pages=[];
  const emptyPages=[], truncatedPages=[], failedPages=[];
  let deadline, stopped=false;
  try {
    return await Promise.race([(async()=>{
      const pdf = await job.promise;
      const inspected=Math.min(pageLimit,pdf.numPages);
      for (let number=1;number<=inspected && !stopped;number++) {
        let page;
        try {
          page=await pdf.getPage(number);
          const contents=await page.getTextContent();
          let text='';
          for (const item of contents.items) {
            const part=(item.str??'')+(item.hasEOL?'\n':' ');
            const remaining=textLimit-text.length;
            if (part.length>remaining) {
              text+=part.slice(0,remaining).replace(/[\uD800-\uDBFF]$/u,'');
              truncatedPages.push(number);
              break;
            }
            text+=part;
          }
          if (text.trim()) pages.push({page:number,text});
          else emptyPages.push(number);
        } catch {
          if (!stopped) failedPages.push(number);
        } finally {
          page?.cleanup();
        }
      }
      return {pages, coverage:{inspected,total:pdf.numPages,emptyPages,truncatedPages,failedPages}};
    })(),new Promise((_,reject)=>{deadline=setTimeout(()=>{
      stopped=true;
      reject(new Error('PDF-Zeitlimit'));
    },20000);})]);
  } finally {
    clearTimeout(deadline);
    await job.destroy().catch(()=>{});
  }
}
