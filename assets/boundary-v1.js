import { solve, Scene, profile, dialog, reference, current, stopDemo } from './lab-direct-v1.js';

const byId = id => document.getElementById(id);
const names = ['d · нормаль v₁/c₁', 'f · касательная v₂/c₁', 'h · касательная v₃/c₁', 's₀ · начальный сдвиг'];
const decimal = x => String(x).replace('.', ',');
const fmt = x => decimal(+x.toPrecision(8));
let last;

byId('direct').onclick = () => {
  stopDemo();
  dialog('Скорость границы · § 2.4', `
    <form id="direct-form">
      <div>
        <small>Материал № 2 · p₀ = −0,006 · g₀ = 0. Все три скорости заданы в единицах c₁. Коэффициент k здесь не применяется.</small>
        ${names.map((label,i)=>`<label>${label}<input type="text" inputmode="text" autocomplete="off" id="wall-${i}" required></label>`).join('')}
        <label>β, ГПа<select id="wall-beta"><option value="-0.3">−0,3</option><option value="0.3">+0,3</option></select></label>
        <button class="wide" type="submit">Рассчитать</button>
        <div class="presets">
          <button type="button" class="outline" id="wall-copy">Из текущего k</button>
          <button type="button" class="outline" id="wall-example">Пример k = −0,2</button>
        </div>
        <output id="wall-answer" aria-live="polite"></output>
      </div>
      <div id="wall-result">
        <canvas id="wall-scene"></canvas>
        <small>Деформации ×20 · фронты раздвинуты для наглядности</small>
        <label><span id="wall-clock"></span><input aria-label="Время опыта" id="wall-time" type="range" min="0" max="0.4" step="0.001" value="0.4"></label>
        <label>Профиль<select id="wall-field">${['r','p','g','s','v1','v2','v3'].map(key=>`<option>${key}</option>`).join('')}</select></label>
        <div id="wall-plot"></div>
      </div>
    </form>`);
  const form = byId('direct-form'), result = byId('wall-result'), answer = byId('wall-answer');
  const inputs = names.map((_,i)=>byId('wall-'+i));
  const beta = byId('wall-beta'), time = byId('wall-time'), field = byId('wall-field');
  const scene = new Scene(byId('wall-scene'),()=>{});
  let solution;
  function draw(){
    if(!solution) return;
    const t = Number(time.value);
    byId('wall-clock').textContent = 't = '+decimal(t);
    scene.set(solution,t,{stretch:true,scale:20,grid:true,labels:true,probe:null});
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
      const [d,f,h,s] = values;
      if(d<=0 || s<=0) throw Error('Для этой ветви нужны сжатие d > 0 и сдвиг s₀ > 0.');
      solution = solve(s,null,+beta.value,[d,f,h]);
      last = [...values,+beta.value];
      const {fast,rotation,slowFront,slowBack,kind,packet} = solution;
      const slow = kind==='zero'?'отсутствует':kind==='fan'?'веер '+fmt(slowFront)+' … '+fmt(slowBack):'скачок '+fmt(slowFront);
      answer.innerHTML = `<strong>Скорости фронтов / c₁</strong><br>Быстрый скачок · ${fmt(fast)}<br>Поворот · ${rotation===null?'отсутствует':fmt(rotation)}<br>Медленная волна · ${slow}<br>Δr = ${fmt(solution.h)}<br>(p, g, s) на границе<br>${packet.wall.F.map(fmt).join(' / ')}<small>Невязка скорости · ${fmt(packet.boundaryError)}</small>`;
      result.hidden = false;
      draw();
    } catch(error) {
      invalidate('Расчёт не выполнен. '+error.message);
    }
  }
  function fill(values){
    inputs.forEach((input,i)=>input.value=decimal(values[i]));
    beta.value = String(values[4]);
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
  fill(last??copy());
};
