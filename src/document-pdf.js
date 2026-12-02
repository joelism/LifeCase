import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = new URL(worker, document.baseURI).href;

export async function pdfEvidence(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  // No remote resources or form/JavaScript execution; read only the selected local bytes.
  const job = getDocument({data, enableXfa:false, useWorkerFetch:false, useWasm:false, disableFontFace:true, isEvalSupported:false});
  const pages=[];
  let deadline;
  try {
    return await Promise.race([(async()=>{
      const pdf = await job.promise;
      for (let number=1;number<=Math.min(25,pdf.numPages);number++) {
        const page=await pdf.getPage(number);
        const contents=await page.getTextContent();
        const text=contents.items.map(item=>(item.str??'')+(item.hasEOL?'\n':' ')).join('').slice(0,16000);
        if (text.trim()) pages.push({page:number,text});
        page.cleanup();
      }
      return {pages,limited:pdf.numPages>25};
    })(),new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error('PDF-Zeitlimit')),20000);})]);
  } finally {
    clearTimeout(deadline);
    await job.destroy().catch(()=>{});
  }
}
