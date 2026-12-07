import type { PointResult, anchor, calibrate } from '../core/obliqueStudy.ts';
type Wave=PointResult['semi']['waves'][number];
interface MapData {
  version:string;baseline:ReturnType<typeof anchor>;roots:number[];cle:ReturnType<typeof calibrate>;
  settings:{T:number;length:number;grids:number[];fanSteps:number[];cfl:number;units:string;fields:string[]};points:PointResult[];
}
const byId=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id)! as T;
const select=byId<HTMLSelectElement>('factor'),status=byId('status'),load=byId<HTMLInputElement>('load');
const decimal=(v:number,n=7)=>v.toLocaleString('ru-RU',{maximumFractionDigits:n});
const exp=(x:number)=>x.toExponential(2).replace('.',',');
const colors={fan:'#288980',shock:'#bd5539',rotation:'#705fa6',contact:'#346cb1',ray:'#288980'};
const labels={fan:'веер',shock:'скачок',rotation:'поворот',contact:'контакт',ray:'луч'};
const names={fast:'быстрая',neutral:'нейтральная',slow:'медленная'};
function diagram(id:string,waves:Wave[],T:number){
  const x=(t:number)=>36+266*t/T, y=(z:number)=>161-137*z/.5;
  const parts=[`<path d="M36 19V161H304" fill="none" stroke="currentColor"/><g fill="currentColor" font-size="10"><text x="5" y="14">x₁/L</text><text x="10" y="29">0,5</text><text x="22" y="163">0</text><text x="268" y="180">0,4</text><text x="108" y="183">t c₁/L</text></g>`];
  for(const w of waves){
    const top=y(T*w.front),bottom=y(T*w.back);
    if(w.type==='fan')parts.push(`<path d="M36 161 L${x(T)} ${top} V${bottom} Z" fill="${colors.fan}" fill-opacity=".35" stroke="${colors.fan}" stroke-width="1"/>`);
    else parts.push(`<path d="M36 161 L${x(T)} ${top}" stroke="${colors[w.type]}" stroke-width="2" ${w.type==='rotation'?'stroke-dasharray="4 4"':''}/>`);
  }
  byId(id).innerHTML=parts.join('');
}
function regimeMap(roots:number[],min:number,max:number,k:number){
  const x=(h:number)=>32+572*(h-min)/(max-min);
  const intervals=[min,...roots,max];
  let s='';
  for(let i=0;i<3;i++)s+=`<rect x="${x(intervals[i])}" y="27" width="${x(intervals[i+1])-x(intervals[i])}" height="18" fill="${i===1?colors.shock:colors.fan}"/>`;
  s+=`<path d="M${x(k)-4} 19h8l-4 7z" fill="currentColor"/>`;
  for(const v of [min,...roots,max]){
    const label=decimal(v,6), first=v===roots[0],second=v===roots[1];
    s+=`<text x="${x(v)+(first?-3:second?3:0)}" y="65" fill="currentColor" font-size="13" text-anchor="${first?'end':second?'start':'middle'}">${label}</text>`;
  }
  byId('map').innerHTML=s;
}
function equalNumbers(a:unknown,b:unknown,tol:number):boolean{
  if(typeof a==='number' && typeof b==='number')return Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tol*(1+Math.abs(a));
  if(a===null||b===null||typeof a!=='object'||typeof b!=='object')return a===b;
  const left=a as Record<string,unknown>,right=b as Record<string,unknown>,keys=Object.keys(left);
  return keys.length===Object.keys(right).length && keys.every(k=>Object.hasOwn(right,k)&&equalNumbers(left[k],right[k],tol));
}
async function initialize(){
  const response=await fetch('./studies/oblique-map.json');
  if(!response.ok)throw Error('Не удалось загрузить карту');
  const data:MapData=await response.json();
  let worker:Worker|undefined;
  for(const p of data.points)select.add(new Option(decimal(p.k),String(p.k)));
  select.value='1';select.disabled=false;load.disabled=false;
  byId<HTMLButtonElement>('rerun').disabled=byId<HTMLButtonElement>('save').disabled=false;
  const saved=()=>data.points.find(p=>p.k===Number(select.value))!;
  const config=(p:PointResult)=>({version:data.version,k:p.k,velocity:p.velocity,F0:data.baseline.F0,
    material:data.baseline.material,cle:data.cle,settings:data.settings});
  function display(p:PointResult){
    byId('bounds').textContent='Зелёный — веер. Между k = '+decimal(data.roots[0])+' и '+decimal(data.roots[1])+' — медленный скачок. На обеих границах его амплитуда обращается в ноль.';
    byId('motion').textContent='v / c₁ = ('+p.velocity.map(v=>decimal(v)).join(' · ')+')';
    regimeMap(data.roots,data.points[0].k,data.points.at(-1)!.k,p.k);
    for(const [id,s] of [['mo',p.semi],['cle',p.cle]] as const){
      diagram(id,s.waves,data.settings.T);
      byId(id+'-note').textContent=s.waves.map(w=>names[w.family]+' ('+labels[w.type]+')').join(' → ')+'. На границе p = '+decimal(s.wall[0],9)+'.';
    }
    const rows=byId('rows');rows.replaceChildren();
    const add=(xs:string[])=>{const tr=document.createElement('tr');for(const x of xs){const td=document.createElement('td');td.textContent=x;tr.append(td)}rows.append(tr)};
    add(['МО · полуаналитика','непрерывный профиль','ориентир',decimal(p.semi.waves[0].front)]);
    p.fronts.forEach(r=>add(['МО · фронты','Δ = '+decimal(r.step),exp(r.errors[0]),decimal(r.waves[0].front)]));
    p.fv.forEach(r=>add(['МО · конечные объёмы',r.N+' ячеек',exp(r.errors[0]),'—']));
    add(['CLE · точное решение','ветвь сжатия','эталон',decimal(p.cle.waves[0].front)]);
    p.cleFV.forEach(r=>add(['CLE · конечные объёмы',r.N+' ячеек',exp(r.errors[0]),'—']));
  }
  function rerun(){
    worker?.terminate();
    const old=saved();
    worker=new Worker(new URL('./obliqueWorker.ts',import.meta.url),{type:'module'});
    status.textContent='Пересчитывается k = '+decimal(old.k)+'…';
    worker.onmessage=({data:reply})=>{
      worker?.terminate();worker=undefined;
      if(reply.error){status.textContent='Остановка расчёта. '+reply.error;return}
      const point=reply.point as PointResult;
      display(point);
      status.textContent=equalNumbers(old,point,5e-8)?'Пересчёт совпал с архивом в пределах допуска 5·10⁻⁸ (1 + |a|).':
        'Пересчёт отличается от архива. В таблице показан текущий результат.';
    };
    worker.onerror=()=>{status.textContent='Ошибка браузерного расчёта';worker?.terminate();worker=undefined};
    worker.postMessage(old.k);
  }
  select.onchange=()=>{worker?.terminate();worker=undefined;display(saved());status.textContent='Архивный расчёт.'};
  byId('rerun').onclick=rerun;
  byId('save').onclick=()=>{
    const p=saved(),blob=new Blob([JSON.stringify(config(p),null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='oblique-k-'+p.k+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
  };
  load.onchange=async()=>{
    try{
      const file=load.files?.[0];if(!file)return;
      if(file.size>32768)throw Error('Ожидается файл одной точки');
      const input=JSON.parse(await file.text());
      const row=data.points.find(r=>r.k===input?.k);
      if(!row||!equalNumbers(config(row),input,0))throw Error('Параметры или версия опыта отличаются от опубликованного протокола');
      select.value=String(row.k);display(row);rerun();
    }catch(err){status.textContent='Файл не принят. '+(err instanceof Error?err.message:String(err))}
    finally{load.value=''}
  };
  display(saved());status.textContent='Архивный расчёт.';
}
initialize().catch(e=>{status.textContent=String(e instanceof Error?e.message:e)});
