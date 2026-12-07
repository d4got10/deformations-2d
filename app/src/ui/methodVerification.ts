const experiment = document.querySelector<HTMLSelectElement>('#experiment')!;
const resolution = document.querySelector<HTMLSelectElement>('#resolution')!;
const names: Record<string,string> = {fv:'Конечные объёмы',fronts:'Волновые фронты',hybrid:'Гибридный',
  characteristics:'Характеристический',semianalytic:'Полуаналитический'};
const references:Record<string,string> = {
  hooke:'Точный профиль состоит из двух продольных и двух поперечных границ. Заданное t = 0,32.',
  'uniaxial-2022-Ia':'Точный одноосный решатель даёт шесть разрывов в момент t = 2,5.',
  'two-pulses':'При t = 0,5 ориентиром служит метод конечных объёмов на 1600 ячейках/L. При сравнении сеток 800 и 1600 ошибка p между ними равна 1,43·10⁻⁵.',
};
document.querySelector<HTMLAnchorElement>('#paper')!.href = new URL('../../../docs/model/model.pdf',import.meta.url).href;

async function showStudy() {
  const response = await fetch('./studies/method-comparison.csv');
  if(!response.ok) throw new Error(String(response.status));
  // The study exports only numeric values and fixed identifiers without CSV delimiters.
  const [header,...lines]=(await response.text()).trim().split(/\r?\n/);
  const fields=header.split(',');
  const rows=lines.map(line=>Object.fromEntries(line.split(',').map((v,i)=>[fields[i],v])));
  const decimal=(v:string,digits:number)=>Number(v).toLocaleString('ru-RU',{maximumFractionDigits:digits});
  function refresh(){
    const [n,cfl]=resolution.value.split(',').map(Number);
    const selected=rows.filter(r=>r.case===experiment.value && (r.method==='fronts'
      ? Number(r.fanStep)===.00025*100/n : Number(r.cellsPerL)===n && Number(r.cfl)===cfl));
    const body=document.querySelector('#method-rows')!;
    body.replaceChildren();
    for(const row of selected){
      const tr=document.createElement('tr');
      let note='Горизонт достигнут';
      if(row.complete==='0')note='Остановка на фронте';
      else if(row.coarsened==='1')note='Огрубление порогов, линейных наложений '+row.linearPasses;
      else if(Number(row.warnings)>0)note='Есть предупреждение решателя';
      const error=row.L1_p===''?'—':Number(row.L1_p).toExponential(2).replace('.',',');
      for(const value of [names[row.method],decimal(row.end,6),error,row.xHalf===''?'—':decimal(row.xHalf,7),row.fittedCount||'—',
        decimal(String(100*Number(row.energyResidual)),2)+' %',note]){
        const td=document.createElement('td');td.textContent=value;tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    document.querySelector('#reference')!.textContent=references[experiment.value];
    document.querySelector('#step-info')!.textContent='Для метода волновых фронтов шаг разбиения веера по амплитуде равен '+
      decimal(String(.00025*100/n),7)+'. Его событийный шаг задаётся моментами встреч и граничных воздействий.';
  }
  refresh();
  experiment.onchange=resolution.onchange=refresh;
}
showStudy().catch(()=>{document.querySelector('#load-state')!.textContent='Не удалось загрузить таблицу. Полные результаты доступны по ссылке на CSV.';});
