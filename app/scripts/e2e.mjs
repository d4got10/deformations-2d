/**
 * Сквозная проверка интерфейса: собирает приложение, открывает в Chromium,
 * проверяет отсутствие ошибок в консоли, совпадение показанных скоростей волн с расчётным ядром
 * и делает скриншоты. Запуск: npm run build && npm run e2e [папка_для_скриншотов]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const outDir = process.argv[2] ?? 'e2e-screenshots';
mkdirSync(outDir, { recursive: true });
const port = 4179;
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'pipe', detached: true });
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => String(d).includes(String(port)) && resolve());
  server.on('exit', reject);
  setTimeout(resolve, 5000);
});

const errors = [];
const fail = (msg) => {
  errors.push(msg);
  console.error('FAIL:', msg);
};
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH||undefined});
try {
  const oblique = await browser.newPage({viewport:{width:390,height:844}});
  oblique.on('pageerror', e=>fail('oblique: '+e.message));
  await oblique.goto('http://localhost:'+port+'/');
  await oblique.getByRole('link',{name:'Косое нагружение: две модели'}).click();
  await oblique.locator('#factor:enabled').waitFor();
  if(await oblique.locator('#factor option').count()!==36 || await oblique.locator('#rows tr').count()!==11)
    fail('oblique: неполный опыт');
  await oblique.selectOption('#factor','-0.125');
  if(!(await oblique.locator('#mo-note').innerText()).includes('медленная (скачок)'))fail('oblique: неверный режим');
  const [file]=await Promise.all([oblique.waitForEvent('download'),oblique.click('#save')]);
  const saved=readFileSync(await file.path(),'utf8');
  await oblique.selectOption('#factor','1');
  await oblique.locator('#load').setInputFiles({name:'point.json',mimeType:'application/json',buffer:Buffer.from(saved)});
  await oblique.locator('#status').filter({hasText:'Пересчёт совпал'}).waitFor({timeout:90000});
  if(await oblique.locator('#factor').inputValue()!=='-0.125')fail('oblique: повтор другого входа');
  const edited=JSON.parse(saved);edited.velocity[0]=0;
  await oblique.locator('#load').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(edited))});
  await oblique.locator('#status').filter({hasText:'Файл не принят'}).waitFor();
  await oblique.selectOption('#factor','1');
  await oblique.click('#rerun');
  await oblique.locator('#status').filter({hasText:'Пересчёт совпал'}).waitFor({timeout:90000});
  if(await oblique.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))fail('oblique: ширина телефона');
  await oblique.screenshot({path:outDir+'/oblique-mobile.png',fullPage:true});
  await oblique.setViewportSize({width:1100,height:850});
  await oblique.screenshot({path:outDir+'/oblique-desktop.png',fullPage:true});
  await oblique.close();
  const study = await browser.newPage({viewport:{width:390,height:844}});
  study.on('pageerror', e => fail('verification: '+e.message));
  await study.goto('http://localhost:'+port+'/');
  await study.getByRole('link',{name:'Проверка пяти методов'}).click();
  await study.locator('#method-rows tr').first().waitFor();
  for(const test of ['hooke','uniaxial-2022-Ia','two-pulses']){
    await study.selectOption('#experiment',test);
    for(const value of ['100,0.4','200,0.4','400,0.4','100,0.2','100,0.1']){
      await study.selectOption('#resolution',value);
      if(await study.locator('#method-rows tr').count()!==5)fail('verification: missing method in '+test+' '+value);
    }
  }
  await study.selectOption('#resolution','400,0.4');
  const stopped=study.locator('#method-rows tr').filter({hasText:'Полуаналитический'});
  if(!(await stopped.innerText()).includes('Остановка') || await stopped.locator('td').nth(2).innerText()!=='—')
    fail('verification: incomplete calculation compared at target time');
  const pdf=await study.request.get(await study.locator('#paper').getAttribute('href'));
  if(!pdf.ok() || (await pdf.body()).subarray(0,5).toString()!=='%PDF-')fail('verification: missing manuscript');
  if(await study.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))fail('verification: mobile overflow');
  await study.screenshot({path:outDir+'/method-verification-mobile.png',fullPage:true});
  await study.setViewportSize({width:1000,height:900});
  await study.screenshot({path:outDir+'/method-verification.png',fullPage:true});
  await study.close();
  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1500 }, colorScheme: scheme });
    page.on('console', (m) => m.type() === 'error' && fail(`console: ${m.text()}`));
    page.on('pageerror', (e) => fail(`pageerror: ${e.message}`));
    await page.goto(`http://localhost:${port}/`);

    // Серия ударов открывается сразу, без переключения вкладок.
    if (!(await page.locator('#s-scene').isVisible())) fail('серия ударов не открылась при загрузке');
    await page.waitForFunction(() => window.__series?.hyb?.analytic && window.__series.computing === 0, null, { timeout: 60000 });
    if ((await page.locator('#s-method').inputValue()) !== 'semianalytic') fail('по умолчанию не выбран полуаналитический метод');
    await page.selectOption('#s-material', 'Материал 2, ненапряжённая среда p0 = s0 = 0');
    await page.waitForFunction(() => window.__series?.hyb?.analytic && window.__series.computing === 0 && window.__series.F0.every(v=>v===0), null, {timeout:60000});
    const analytic = await page.evaluate(() => ({ a: window.__series.hyb.analytic, steps: window.__series.hyb.steps }));
    if (analytic.a.reason !== 'horizon' || analytic.a.launches !== 6 || analytic.steps !== 0) fail('стандартная одноосная серия не рассчитана автомодельно');
    await page.screenshot({path: `${outDir}/series-semianalytic-${scheme}.png`, fullPage: false});
    await page.selectOption('#s-method', 'characteristics');
    await page.waitForFunction(() => window.__series?.hyb?.smoothMethod === 'characteristics' && !window.__series.hyb.analytic && window.__series.computing === 0, null, { timeout: 60000 });
    if (await page.evaluate(() => window.__series.hyb.segments.some(s => s.kind !== 'shock'))) fail('в характеристическом режиме найден искусственный фронт веера');
    if (!(await page.locator('#s-t-end').isEnabled())) fail('нет настройки горизонта характеристик');
    await page.screenshot({ path: `${outDir}/series-characteristics-${scheme}.png`, fullPage: false });
    await page.selectOption('#s-method', 'fronts');
    await page.waitForFunction(() => window.__series?.res && window.__series.computing === 0, null, { timeout: 60000 });
    const ser = await page.evaluate(() => ({ kin: window.__series.res.kinematicError, n: window.__series.res.frames.length, w: window.__series.res.work, e: window.__series.res.energyGain }));
    if (Math.abs(ser.kin) > 1e-8) fail(`серия ударов: кинематический баланс ${ser.kin}`);
    const ftxt = await page.locator('#s-status').innerText();
    if (!ftxt.includes('Метод волновых фронтов')) fail('по умолчанию должен быть метод волновых фронтов');
    if (await page.evaluate(() => window.__series.fronts.warnings.length)) fail('метод фронтов выдал предупреждения');
    await page.screenshot({ path: `${outDir}/series-fronts-${scheme}.png`, fullPage: false });
    if (ser.n < 100) fail(`серия ударов: мало кадров ${ser.n}`);
    if (!(ser.w >= ser.e)) fail('серия ударов: прирост энергии больше работы границы');
    // масштабирование диаграммы x–t и выбор точки щелчком
    {
      const box = await page.locator('#s-xt').boundingBox();
      const cx = box.x + box.width * 0.4;
      const cy = box.y + box.height * 0.6;
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -600);
      await page.waitForTimeout(150);
      if (!(await page.evaluate(() => window.__series.xtWin))) fail('колесо мыши не приблизило диаграмму x–t');
      await page.mouse.click(cx, cy);
      await page.waitForTimeout(150);
      const pk = await page.evaluate(() => ({ pick: window.__series.xtPick, t: window.__series.t, playing: window.__series.playing }));
      if (!pk.pick) fail('щелчок не выбрал точку на диаграмме');
      else if (Math.abs(pk.t - pk.pick.t) > 1e-9 || pk.playing) fail('щелчок не перевёл время анимации на выбранный момент');
      if (pk.pick && !pk.pick.lines.some((l) => l.includes('встреча') || l.includes('у границы')) && !pk.pick.lines.some((l) => l.includes('p = u1,1')))
        fail('в подписи точки нет значений деформаций');
      await page.locator('#s-xt').screenshot({ path: `${outDir}/xt-zoom-pick-${scheme}.png` });
      await page.mouse.dblclick(cx, cy);
      await page.waitForTimeout(150);
      if (await page.evaluate(() => window.__series.xtWin)) fail('двойной щелчок не вернул весь вид');
    }
    // растяжение: шаблон «сжатие → растяжение → сжатие», слабые фронты
    await page.selectOption('#s-pulse-preset', 'Сжатие → растяжение → сжатие');
    await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts && window.__series.pulses.some((p) => p.d < 0), null, { timeout: 60000 });
    if (await page.evaluate(() => window.__series.fronts.warnings.length)) fail('растяжение: метод фронтов выдал предупреждения');
    await page.check('#s-weak-fronts');
    await page.selectOption('#s-field', 's');
    await page.waitForTimeout(300);
    await page.locator('#s-xt').screenshot({ path: `${outDir}/series-tension-weak-${scheme}.png` });
    await page.uncheck('#s-weak-fronts');
    await page.selectOption('#s-field', 'p');
    // материал 2 со слабым предсжатием: сжатие и растяжение бегут с разной скоростью
    await page.selectOption('#s-material', { index: 2 });
    await page.selectOption('#s-pulse-preset', 'Удар, затем рывок (сравнить скорости сжатия и растяжения)');
    await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts && window.__series.F0[0] === -0.0005 && window.__series.pulses.length === 2, null, { timeout: 90000 });
    if (await page.evaluate(() => window.__series.fronts.warnings.length)) fail('материал 2, растяжение: предупреждения метода фронтов');
    await page.locator('#s-xt').screenshot({ path: `${outDir}/series-m2-tension-${scheme}.png` });
    // мелкий шаг веера: расчёт идёт с новым шагом и без предупреждений
    await page.selectOption('#s-fan-step', '0.0001');
    await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts && window.__series.fanStep === 1e-4, null, { timeout: 120000 });
    await page.waitForTimeout(300);
    if (await page.evaluate(() => window.__series.computing !== 0 || window.__series.fronts.warnings.length)) fail('мелкий шаг веера: расчёт не завершился или с предупреждениями');
    await page.selectOption('#s-fan-step', '0.00025');
    // конечные объёмы считаются до того же момента и на той же длине, что и метод фронтов
    {
      await page.waitForTimeout(300);
      await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts && window.__series.fanStep === 2.5e-4, null, { timeout: 120000 });
      const ref = await page.evaluate(() => ({ tEnd: window.__series.tEnd, xView: window.__series.xView }));
      await page.selectOption('#s-method', 'fv');
      await page.waitForFunction(() => window.__series.computing === 0 && window.__series.res && !window.__series.fronts && window.__series.fvMeta, null, { timeout: 180000 });
      const fv = await page.evaluate(() => ({ tEnd: window.__series.tEnd, xView: window.__series.xView, kin: window.__series.res.kinematicError }));
      if (Math.abs(fv.tEnd - ref.tEnd) > 1e-6 * ref.tEnd || Math.abs(fv.xView - ref.xView) > 1e-6 * ref.xView) fail(`КО: время/длина не совпали с методом фронтов: ${JSON.stringify({ fv, ref })}`);
      if (Math.abs(fv.kin) > 1e-12) fail(`КО на длинном отрезке: нарушен кинематический баланс ${fv.kin}`);
      await page.locator('#s-xt').screenshot({ path: `${outDir}/series-fv-long-${scheme}.png` });
      // гибрид: ударные волны выделены, вееры на сетке; без лавины событий и с точными балансами
      await page.selectOption('#s-method', 'hybrid');
      await page.waitForFunction(() => window.__series.computing === 0 && window.__series.hyb, null, { timeout: 180000 });
      const hy = await page.evaluate(() => ({ w: window.__series.hyb.warnings, kin: window.__series.hyb.kinematicError, ev: window.__series.hyb.events, segs: window.__series.hyb.segments.length, work: window.__series.hyb.work, gain: window.__series.hyb.energyGain, diss: window.__series.hyb.shockDissipation }));
      if (hy.w.length) fail(`гибрид: предупреждения ${hy.w}`);
      if (Math.abs(hy.kin) > 1e-7) fail(`гибрид: кинематический баланс ${hy.kin}`);
      if (hy.ev > 500 || !hy.segs) fail(`гибрид: событий ${hy.ev}, отрезков фронтов ${hy.segs}`);
      // остаток — численная диссипация на ударных волнах, возникших на сетке из волн сжатия (не выделяются);
      // здесь (слабое предсжатие, переход через p = 0) ~8 % на 200 ячеек/L и убывает с измельчением
      if (Math.abs(hy.work - hy.gain - hy.diss) > 0.15 * Math.abs(hy.work)) fail(`гибрид: энергетический баланс ${JSON.stringify(hy)}`);
      await page.evaluate(() => {
        const r = document.getElementById('s-time');
        r.value = '0.3';
        r.dispatchEvent(new Event('input'));
      });
      await page.waitForTimeout(300);
      if ((await page.locator('#s-profiles canvas').count()) !== 4) fail('гибрид: профилей должно быть 4');
      await page.locator('#s-xt').screenshot({ path: `${outDir}/series-hybrid-${scheme}.png` });
      await page.locator('#s-profiles').screenshot({ path: `${outDir}/series-hybrid-profiles-${scheme}.png` });
      await page.selectOption('#s-method', 'fronts');
      await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts, null, { timeout: 120000 });
      // ненапряжённая среда (p0 = s0 = 0) и предварительное растяжение: оба точных метода считают без ошибок
      for (const idx of [3, 4]) {
        await page.selectOption('#s-material', { index: idx });
        await page.waitForTimeout(300);
        await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts, null, { timeout: 120000 });
        const fr = await page.evaluate(() => ({ err: window.__series.error, w: window.__series.fronts.warnings, kin: window.__series.fronts.kinematicError, F0: window.__series.F0 }));
        // у материала 2 около p = 0 метод фронтов уходит в огрублённый режим (пороги 1e-7): баланс ~1e-5
        if (fr.err || fr.w.length || Math.abs(fr.kin) > 1e-4) fail(`фронты, F0 = ${fr.F0}: ${JSON.stringify(fr)}`);
        await page.selectOption('#s-method', 'hybrid');
        await page.waitForFunction(() => window.__series.computing === 0 && window.__series.hyb, null, { timeout: 180000 });
        const h2 = await page.evaluate(() => ({ err: window.__series.error, w: window.__series.hyb.warnings, kin: window.__series.hyb.kinematicError, F0: window.__series.F0 }));
        if (h2.err || h2.w.length || Math.abs(h2.kin) > 1e-10) fail(`гибрид, F0 = ${h2.F0}: ${JSON.stringify(h2)}`);
        if (idx === 4) await page.locator('#s-xt').screenshot({ path: `${outDir}/series-zero-state-${scheme}.png` });
        await page.selectOption('#s-method', 'fronts');
        await page.waitForFunction(() => window.__series.computing === 0 && window.__series.fronts, null, { timeout: 120000 });
      }
    }
    await page.selectOption('#s-material', { index: 0 });
    // один удар: численное решение совпадает с точным (пунктир)
    await page.selectOption('#s-pulse-preset', 'Один удар (проверка по §2.3)');
    await page.waitForFunction(() => window.__series.computing === 0 && window.__series.res && window.__series.pulses.length === 1, null, { timeout: 60000 });
    await page.waitForTimeout(400);
    await page.click('#s-play');
    // момент t = 0.5 — до окончания одиночного удара (там показывается точное решение §2.3)
    await page.evaluate(() => {
      const r = document.getElementById('s-time');
      r.value = String(0.5 / window.__series.tEnd);
      r.dispatchEvent(new Event('input'));
    });
    await page.waitForTimeout(300);
    if ((await page.locator('#s-profiles canvas').count()) !== 4) fail('профилей серии должно быть 4');
    const nser = await page.evaluate(() => window.__profSeries);
    if (nser !== 2) fail(`нет точного решения на профилях: серий ${nser}`);
    // масштаб профилей колесом
    {
      await page.locator('#s-profiles canvas').first().scrollIntoViewIfNeeded();
      const pb = await page.locator('#s-profiles canvas').first().boundingBox();
      await page.mouse.move(pb.x + pb.width * 0.3, pb.y + pb.height * 0.5);
      await page.mouse.wheel(0, -500);
      await page.waitForTimeout(100);
      if (!(await page.evaluate(() => window.__profWin))) fail('колесо не приблизило профили');
      await page.mouse.dblclick(pb.x + pb.width * 0.3, pb.y + pb.height * 0.5);
      await page.waitForTimeout(100);
      if (await page.evaluate(() => window.__profWin)) fail('двойной щелчок не вернул весь вид профилей');
    }
    await page.selectOption('#s-field', 's');
    await page.screenshot({ path: `${outDir}/series-${scheme}.png`, fullPage: true });
    if (!(await page.locator('#s-scene').isVisible())) fail('2D-сечение серии не видно');

    // Редактирование h на оставшейся странице и расчёт чисто касательного воздействия.
    await page.uncheck('#s-until-quiet');
    await page.selectOption('#s-pulse-preset', 'Чисто сдвиговый удар (d = 0)');
    const shearInput = page.getByRole('spinbutton', { name: 'касательная скорость h удара 1', exact: true });
    await shearInput.fill('-0.001');
    await shearInput.dispatchEvent('change');
    await page.waitForFunction(() => window.__series.computing === 0 && window.__series.pulses[0].h === -0.001 && window.__series.res.frames.at(-1).ub3 < 0, null, { timeout: 60000 });
    if (await page.evaluate(() => Math.abs(window.__series.res.shearKinematicError) > 1e-6)) fail('касательное воздействие: нарушен сдвиговый баланс');
    await page.selectOption('#s-field', 'v3');
    if (!(await page.locator('#s-boundary').innerText()).includes('h = v3/c1')) fail('нет графика касательной скорости');
    await page.screenshot({ path: `${outDir}/series-shear-${scheme}.png`, fullPage: false });

    // Удалённые режимы и навигация больше не присутствуют в DOM.
    if (await page.locator('[role=tab], #page-impact, #page-load, #i-scene, #i-view-3d, #s-view-3d, #i-3d, #s-3d').count())
      fail('обнаружен удалённый интерфейс');
    if (await page.evaluate(() => typeof window.__impact !== 'undefined')) fail('инициализирована удалённая вкладка');

    // Показательный шаблон: автоматическая согласованная настройка и карта областей.
    await page.selectOption('#s-pulse-preset', 'Демонстрация метода: встреча двух непрерывных вееров');
    await page.waitForFunction(() => window.__series.computing===0 && window.__series.hyb?.analytic?.interactionType==='fan-fan',null,{timeout:60000});
    if((await page.locator('#s-material').inputValue())!=='Материал 2 — демонстрационный (p0 = s0 = 0)')fail('демонстрация не выбрала материал');
    if((await page.locator('#s-method').inputValue())!=='semianalytic' || (await page.locator('#s-field').inputValue())!=='s')fail('не выбрано представление демонстрации');
    const demo=await page.evaluate(()=>({N:window.__series.hyb.N,tEnd:window.__series.tEnd,t:window.__series.t,playing:window.__series.playing,failure:window.__series.hyb.failure,moving:window.__series.hyb.movingChecks}));
    if(demo.N!==20 || !(demo.moving?.segments>0) || Math.abs(demo.tEnd-.19)>1e-12 || demo.playing || demo.failure)fail('демонстрация не воспроизвела проверенный расчёт');
    if(!(await page.locator('#s-regions-panel').isVisible()))fail('нет карты областей');
    if(!(await page.locator('#s-region-summary').innerText()).includes('Характеристический расчёт'))fail('нет пояснения численного окна');
    await page.locator('#s-regions').scrollIntoViewIfNeeded();
    const rb=await page.locator('#s-regions').boundingBox();
    await page.mouse.click(rb.x+52+(.185/.19)*(rb.width-66),rb.y+rb.height-32-(.11/.235)*(rb.height-48));
    if(!(await page.locator('#s-region-pick').innerText()).includes('Характеристики'))fail('щелчок в численной области не определил метод');
    // The new calculation marker is selectable on the dedicated diagram only.
    const marker=await page.evaluate(()=>({t:window.__series.hyb.analytic.until,x:window.__series.hyb.analytic.x}));
    await page.mouse.click(rb.x+52+(marker.t/.19)*(rb.width-66),rb.y+rb.height-32-(marker.x/.235)*(rb.height-48));
    if(!(await page.locator('#s-region-pick').innerText()).includes('Переход к численному этапу'))fail('служебная отметка не перемещена на карту областей');
    await page.locator('#s-xt').scrollIntoViewIfNeeded();
    const xb=await page.locator('#s-xt').boundingBox();
    await page.mouse.click(xb.x+52+(marker.t/.19)*(xb.width-66),xb.y+xb.height-34-(marker.x/.235)*(xb.height-60));
    if(await page.evaluate(()=>window.__series.xtPick?.lines.some(s=>/Переход к численному этапу|Перестройка|Выделение нового разрыва/.test(s))))fail('служебные отметки всё ещё выбираются на основной t–x диаграмме');
    await page.locator('#s-xt').screenshot({path:`${outDir}/physical-xt-${scheme}.png`});
    await page.locator('#s-regions-panel').screenshot({path:`${outDir}/calculation-regions-${scheme}.png`});
    await page.click('#s-region-focus');
    if(!(await page.evaluate(()=>window.__series.xtWin?.t0>.1)))fail('приближение взаимодействия не сработало');

    await page.check('#s-meshless-fans');
    await page.waitForFunction(()=>window.__series.computing===0 && window.__series.hyb?.meshless?.steps>0,null,{timeout:60000});
    await page.click('#s-region-focus');
    const localized=await page.evaluate(()=>{
      const s=window.__series,p=s.hyb.meshless;
      return s.t>p.start && s.t<p.end && s.hyb.tEnd===.19 && !s.hyb.failure;
    });
    if(!localized || !(await page.locator('#s-region-summary').innerText()).includes('Бессеточное взаимодействие'))
      fail('не показан принятый бессеточный участок');
    await page.locator('#s-regions-panel').screenshot({path:`${outDir}/meshless-fans-${scheme}.png`});
    await page.selectOption('#s-pulse-preset','Демонстрация метода: разделение и слияние областей');
    await page.waitForFunction(()=>window.__series?.hyb?.topologyChecks?.merges>0 && window.__series.computing===0 && Math.abs(window.__series.tEnd-.21)<1e-12,null,{timeout:60000});
    await page.evaluate(()=>{
      const r=document.getElementById('s-time');
      r.value=String(.186/window.__series.tEnd);r.dispatchEvent(new Event('input',{bubbles:true}));
    });
    if(!(await page.locator('#s-region-summary').innerText()).includes('; ['))fail('нет нескольких вычислительных областей на сечении');
    await page.locator('#s-regions-panel').screenshot({path:`${outDir}/dynamic-topology-${scheme}.png`});
    await page.selectOption('#s-pulse-preset','Демонстрация метода: восстановление простой волны');
    await page.waitForFunction(()=>window.__series?.hyb?.recoveryChecks?.accepted>0&&window.__series.computing===0&&Math.abs(window.__series.tEnd-.24)<1e-12,null,{timeout:60000});
    if(!(await page.locator('#s-fan-recovery').isChecked()))fail('демонстрация не включила восстановление');
    const recovered=await page.evaluate(()=>({r:window.__series.hyb.recoveryChecks,patch:window.__series.hyb.dynamicWindows.at(-1).recovered?.[0],failure:window.__series.hyb.failure}));
    if(recovered.failure||!recovered.patch||recovered.r.recoveredCellUpdates<100)fail('не восстановлена непрерывная волна');
    if(!(await page.locator('#s-region-summary').innerText()).includes('восстановленные волны — 1.1%'))fail('на отдельной карте нет восстановленного участка');
    await page.locator('#s-regions-panel').screenshot({path:`${outDir}/simple-recovery-${scheme}.png`});
    await page.uncheck('#s-fan-recovery');
    await page.waitForFunction(()=>!window.__series.hyb?.recoveryChecks&&window.__series.computing===0,null,{timeout:60000});
    await page.selectOption('#s-pulse-preset','Подвижные границы восстановленной волны');
    await page.waitForFunction(()=>window.__series?.hyb?.waveLifetimes?.some(w=>w.steps>4)&&window.__series.computing===0,null,{timeout:90000});
    if(!(await page.locator('#s-fan-continuation').isChecked()))fail('шаблон не включил продолжение профиля');
    if(!(await page.locator('#s-adaptive-blocks').isChecked()))fail('шаблон не включил подвижную границу');
    if(!(await page.evaluate(()=>window.__series.hyb.meshStorage.maxSavedBytes>0)))fail('сеточные средние профиля не упакованы');
    await page.locator('#s-regions-panel').screenshot({path:`${outDir}/wave-continuation-${scheme}.png`});
    await page.uncheck('#s-fan-continuation');
    await page.waitForFunction(()=>window.__series?.hyb?.recoveryChecks?.accepted>0&&!window.__series.hyb.waveLifetimes&&window.__series.computing===0,null,{timeout:90000});
    // Мобильная ширина: нет горизонтальной прокрутки страницы.
    await page.setViewportSize({ width: 390, height: 900 });
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 1) fail(`горизонтальная прокрутка на телефоне: ${overflow}px`);
    await page.screenshot({ path: `${outDir}/mobile-series-${scheme}.png`, fullPage: false });
    await page.close();
  }
} finally {
  await browser.close();
  process.kill(-server.pid); // вся группа процессов: npx и дочерний vite
}
if (errors.length) {
  console.error(`${errors.length} проблем(ы)`);
  process.exit(1);
}
console.log('e2e: OK');
