import {simpleIntegral,type SimpleProfile} from './simpleWaveRecovery.ts';

export interface StoredChart {start:number; end:number; profile:SimpleProfile; age:number}
interface PackedRun {first:number; last:number; chart:StoredChart; bytes:Uint8Array}
export interface PackedProfileMeans {outside:Float64Array; runs:PackedRun[]; bytes:number; cells:number}

// For each component store only the low bytes that differ from the predicted
// IEEE-754 mean. Keeping the bitwise residual makes re-entry lossless even
// after earlier conservative corrections, including for negative zero.
function bits(){return new DataView(new ArrayBuffer(8));}
export function packProfileMeans(xs:Float64Array,U:Float64Array,charts:StoredChart[]):PackedProfileMeans|null{
  const n=xs.length-1,runs:PackedRun[]=[],exact=bits(),prediction=bits();
  let cells=0,bytes=0,cursor=0;
  for(const chart of charts){
    while(cursor<n && xs[cursor]<chart.start-1e-14)cursor++;
    const first=cursor;
    while(cursor<n && xs[cursor+1]<=chart.end+1e-14)cursor++;
    const last=cursor;
    if(last-first<2)continue;
    const data:number[]=[];
    for(let j=first;j<last;j++){
      const dx=xs[j+1]-xs[j],q=simpleIntegral(chart.profile,chart.age,xs[j],xs[j+1]);
      if(!q){data.length=0;break;}
      for(let k=0;k<4;k++){
        prediction.setFloat64(0,q[k]/dx,true);exact.setFloat64(0,U[4*j+k],true);
        let count=8;
        while(count>0 && prediction.getUint8(count-1)===exact.getUint8(count-1))count--;
        data.push(count);
        for(let b=0;b<count;b++)data.push(prediction.getUint8(b)^exact.getUint8(b));
      }
    }
    if(!data.length || data.length>=(last-first)*32)continue;
    runs.push({first,last,chart,bytes:Uint8Array.from(data)});
    cells+=last-first;bytes+=data.length;
  }
  if(!cells)return null;
  const outside=new Float64Array(4*(n-cells));
  let read=0,write=0;
  for(const {first,last} of runs){
    outside.set(U.subarray(4*read,4*first),write);
    write+=4*(first-read);read=last;
  }
  outside.set(U.subarray(4*read),write);
  return {runs,outside,cells,bytes:bytes+outside.byteLength};
}
export function unpackProfileMeans(xs:Float64Array,packed:PackedProfileMeans):Float64Array{
  const U=new Float64Array(4*(xs.length-1)),word=bits();
  let read=0,write=0;
  for(const {first,last,chart,bytes} of packed.runs){
    const size=4*first-write;
    U.set(packed.outside.subarray(read,read+size),write);read+=size;
    let offset=0;
    for(let j=first;j<last;j++){
      const dx=xs[j+1]-xs[j],q=simpleIntegral(chart.profile,chart.age,xs[j],xs[j+1])!;
      for(let k=0;k<4;k++){
        word.setFloat64(0,q[k]/dx,true);
        const count=bytes[offset++];
        for(let b=0;b<count;b++)word.setUint8(b,word.getUint8(b)^bytes[offset++]);
        U[4*j+k]=word.getFloat64(0,true);
      }
    }
    write=4*last;
  }
  U.set(packed.outside.subarray(read),write);
  return U;
}
