import { solve, Scene, profile, dialog, reference, current, stopDemo } from './lab-direct-v1.js';
import {solveImpact, IMPACT_PRESETS, DISSERTATION_CH2} from './strain-24.js';

const cases = Object.values(IMPACT_PRESETS).filter(p=>p.bc.type==='strain');
const byId = id => document.getElementById(id);
const decimal = x => String(x).replace('.', ',');
const fmt = x => decimal(+x.toPrecision(8));
const triple = vector => vector.map(fmt).join(' / ');
const speeds = ['d · нормаль','f · ось 2','h · ось 3','s₀ · сдвиг'];
const strains = ['p* · нормаль','g* · ось 2','s* · ось 3','s₀ · сдвиг','p₀ · нормаль'];
const defaults = p => [...p.bc.F,p.F0[2],p.F0[0]];
let last;

function fromStrain(p,[normal,g,s,s0,p0]){
  const m = p.material, scale = m.lambda+2*m.mu;
  const material = Object.fromEntries(Object.entries(m).map(([k,v])=>[k,v/scale]));
  const F = [normal,g,s];
  const sol = solveImpact({material,F0:[p0,0,s0],bc:{type:'strain',F}});
  if(!sol) throw Error('Для этих деформаций решение не найдено.');
  if(sol.warnings.length) throw Error(sol.warnings.join(' '));
  const {waves,zones} = sol;
  const initial = zones[0], wall = zones.at(-1);
  const boundaryError = Math.hypot(...F.map((x,i)=>x-wall.F[i]));
  const bands = waves.map(({family,kind,profile,xiFront},i)=>({
    family,kind,points:profile??zones.slice(i,i+2).map(z=>({...z,xi:xiFront}))
  }));
  const slow = waves.find(w=>w.family==='slow');
  const rotation = waves.find(w=>w.family==='neutral')?.xiFront??null;
  const r = z => Math.hypot(z.F[1],z.F[2]);
  const j = waves.indexOf(slow);
  if(!(boundaryError<1e-10 && wall.v[0]>0 && waves.every((w,i)=>w.xiBack>0 &&
      w.xiFront>=w.xiBack && (!i||waves[i-1].xiBack>=w.xiFront-1e-12))))
    throw Error('Проверьте сжатие, порядок волн и граничные условия.');
  if(waves[0].kind!=='shock') throw Error('В этом опыте ожидается быстрый скачок.');
  return {criterion:{s0,beta:m.beta,p1:zones[1].F[0],s1:zones[1].F[2]},
    packet:{initial,wall,bands,boundaryError},target:wall.v,fast:waves[0].xiFront,
    rotation,slowFront:slow.xiFront,slowBack:slow.xiBack,kind:slow.kind,h:r(zones[j+1])-r(zones[j])};
}

function report(sol,isStrain,index,original){
  const {packet,kind,slowBack,slowFront}=sol;
  const refs=index===0?DISSERTATION_CH2.fig16figure:DISSERTATION_CH2.fig18;
  const rows=[];
  for(const band of packet.bands){
    if(band.family==='fast') rows.push(['Быстрый',sol.fast,refs.xi1]);
    else if(band.family==='neutral') rows.push(['Поворот',sol.rotation,refs.xi3]);
    else if(kind==='fan') rows.push(['Голова веера',slowFront,refs.fanFront],['Хвост веера',slowBack,refs.fanBack]);
    else rows.push(['Медленный скачок',slowFront,refs.xi2]);
  }
  const ref = isStrain && original;
  return `<strong>Скорости фронтов / c₁</strong>
    <table><thead><tr><th>Волна</th><th>Расчёт</th>${ref?'<th>Рис. '+(index===0?'16':'18')+'</th>':''}</tr></thead>
    <tbody>${rows.map(([name,x,y])=>`<tr><td>${name}</td><td>${decimal(x.toFixed(6))}</td>${ref?'<td>'+decimal(y)+'</td>':''}</tr>`).join('')}</tbody></table>
    ${sol.rotation===null?'Поворот отсутствует<br>':''}${kind==='zero'?'Медленная волна отсутствует<br>':''}
    Δr = ${fmt(sol.h)}<br>${isStrain?'Скорости (d, f, h)':'Деформации (p*, g*, s*)'}<br>
    ${triple(isStrain?sol.target:packet.wall.F)}
    <small>Невязка ${isStrain?'деформаций':'скорости'} · ${fmt(packet.boundaryError)}</small>
    ${ref&&index===1?'<small>При напечатанном β = −0,3 порядок волн совпадает с рис. 18, скорости расходятся. В списке есть проверка гипотезы β = +0,3.</small>':''}`;
}
byId('direct').onclick = () => openLab(false);
byId('dudko').onclick = () => openLab(true);
function openLab(isStrain,initialCase=0){
  const names = isStrain?strains:speeds;
  stopDemo();
  dialog(isStrain?'Дудко · § 2.4':'Скорость границы', `
    <form id="direct-form">
      <div>
        ${isStrain?`<select id="case24" aria-label="Задача Дудко">
          <option value="0">§ 2.4.1 · Рис. 16 · Материал 1</option>
          <option value="1">§ 2.4.2 · Рис. 18 · Материал 2</option>
          <option value="2">Рис. 18 · Гипотеза β = +0,3</option>
        </select><small id="moduli"></small><small>На границе заданы p*, g*, s*. Начальное состояние покоя, g₀ = 0.</small>`:
        '<small>Материал № 2 · p₀ = −0,006 · g₀ = 0. Все три скорости заданы в единицах c₁. Коэффициент k здесь не применяется.</small>'}
        ${names.map((label,i)=>`<label>${label}<input type="text" inputmode="text" autocomplete="off" id="wall-${i}" required></label>`).join('')}
        <label ${isStrain?'hidden':''}>β, ГПа<select id="wall-beta"><option value="-0.3">−0,3</option><option value="0.3">+0,3</option></select></label>
        <button class="wide" type="submit">Рассчитать</button>
        ${isStrain?'<button type="button" class="outline" id="restore24">Вернуть исходные данные</button>':''}
        <div class="presets" ${isStrain?'hidden':''}>
          <button type="button" class="outline" id="wall-copy">Из текущего k</button>
          <button type="button" class="outline" id="wall-example">Пример k = −0,2</button>
        </div>
        <output id="wall-answer" aria-live="polite"></output>
      </div>
      <div id="wall-result">
        <canvas id="wall-scene"></canvas>
        <small id="wall-scale"></small>
        <label><span id="wall-clock"></span><input aria-label="Время опыта" id="wall-time" type="range" min="0" max="0.4" step="0.001" value="0.4"></label>
        <label>Профиль<select id="wall-field">${['r','p','g','s','v1','v2','v3'].map(key=>`<option>${key}</option>`).join('')}</select></label>
        <div id="wall-plot"></div>
      </div>
    </form>`);
  const form = byId('direct-form'), result = byId('wall-result'), answer = byId('wall-answer');
  const inputs = names.map((_,i)=>byId('wall-'+i));
  const beta = byId('wall-beta'), time = byId('wall-time'), field = byId('wall-field');
  const scene = new Scene(byId('wall-scene'),()=>{});
  const picker=byId('case24');
  let solution;
  function draw(){
    if(!solution) return;
    const t = Number(time.value);
    byId('wall-clock').textContent = 't = '+decimal(t);
    const stretch=!isStrain||picker.value!=='0';
    byId('wall-scale').textContent='Деформации ×20 · '+(stretch?'увеличенные промежутки между фронтами':'физический масштаб x');
    scene.set(solution,t,{stretch,scale:20,grid:true,labels:true,probe:null});
    byId('wall-plot').innerHTML = profile(solution,Math.max(260,result.clientWidth),195,t,null,false,field.value).svg;
  }
  function invalidate(message){
    solution = null;
    result.hidden = true;
    answer.textContent = message;
  }
  function calculate(){
    try {
      const values = inputs.map((input,i)=>{
        const str = input.value.trim().replace('−','-').replace(',','.');
        if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(str)||!Number.isFinite(+str))
          throw Error('Проверьте поле «'+names[i]+'».');
        return +str;
      });
      const index = isStrain?+picker.value:0;
      if(isStrain){
        if(values[3]<=0 || values[4]>=0 || values[0]>=values[4])
          throw Error('Для этого опыта нужны p* < p₀ < 0 и s₀ > 0.');
        solution=fromStrain(cases[index],values);
      }else{
        const [d,f,h,s]=values;
        if(d<=0 || s<=0) throw Error('Для этой ветви нужны сжатие d > 0 и сдвиг s₀ > 0.');
        solution=solve(s,null,+beta.value,[d,f,h]);
        last=[...values,+beta.value];
      }
      answer.innerHTML=report(solution,isStrain,index,values.every((x,i)=>x===defaults(cases[index])[i]));
      result.hidden = false;
      draw();
    } catch(error) {
      invalidate('Расчёт не выполнен. '+error.message);
    }
  }
  function fill(values){
    inputs.forEach((input,i)=>input.value=decimal(values[i]));
    if(!isStrain) beta.value = String(values[4]);
    calculate();
  }
  const copy = ()=>[...current.target,current.criterion.s0,current.criterion.beta];
  byId('wall-copy').onclick = ()=>fill(copy());
  byId('wall-example').onclick = ()=>fill([reference[0],-.2*reference[1],-.2*reference[2],.002,-.3]);
  form.onsubmit = event=>{event.preventDefault();calculate()};
  for(const input of [...inputs,beta]) input.oninput = ()=>invalidate('Параметры изменены. Нажмите «Рассчитать».');
  time.oninput = field.onchange = draw;
  const observer = new ResizeObserver(draw);
  observer.observe(result);
  byId('dialog').addEventListener('close',()=>{observer.disconnect();scene.destroy()},{once:true});
  if(isStrain){
    function reset(){
      const p=cases[+picker.value];
      byId('moduli').textContent='λ, μ, ν, α, β (ГПа) · '+Object.values(p.material).map(decimal).join(' / ');
      fill(defaults(p));
    }
    picker.value=String(initialCase);
    picker.onchange=byId('restore24').onclick=reset;
    reset();
  } else fill(last??copy());
  byId('dialog').scrollTop=0;
};

const figure = new URLSearchParams(location.search).get('dudko');
if(figure==='16'||figure==='18') openLab(true,figure==='16'?0:1);
