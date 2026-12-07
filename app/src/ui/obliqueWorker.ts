import { anchor, pointStudy } from '../core/obliqueStudy.ts';
self.onmessage=(event:MessageEvent<number>)=>{
  try{ self.postMessage({point:pointStudy(event.data,anchor().velocity)}) }
  catch(err){ self.postMessage({error:err instanceof Error?err.message:String(err)}) }
};
