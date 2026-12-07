// Build first, then run with Playwright and Chromium available as for npm run e2e.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const results = new URL('../../docs/semianalytic-stages/results/', import.meta.url);
const fixture = JSON.parse(readFileSync(new URL('difficult-case.json',results),'utf8'));
const workers = readdirSync(new URL('../dist/assets/',import.meta.url)).filter(s=>/^seriesWorker-.*\.js$/.test(s));
assert.equal(workers.length,1);
const server = await preview({preview:{host:'127.0.0.1',port:0,open:false}});
const address = server.httpServer.address();
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:'+address.port+server.config.base);
  const run = await page.evaluate(({problem,worker})=>new Promise((resolve,reject)=>{
    const w = new Worker(new URL('assets/'+worker,location.href),{type:'module'});
    w.onerror = e=>{ w.terminate(); reject(Error(e.message)); };
    w.onmessage = ({data})=>{
      if(data.type==='error'){w.terminate();reject(Error(data.message));return;}
      if(data.type!=='done')return;
      const r=data.res;
      resolve({tEnd:r.tEnd, steps:r.steps, log:r.log, untracked:r.untracked,
        frontChecks:r.frontChecks, failure:r.failure, finalFronts:r.frames.at(-1).fronts,
        kinematicError:r.kinematicError, shearKinematicError:r.shearKinematicError,
        work:r.work, energyGain:r.energyGain, shockDissipation:r.shockDissipation,
        relativeEnergyResidual:(r.work-r.energyGain-r.shockDissipation)/r.work});
      w.terminate();
    };
    w.postMessage({id:1,method:'hybrid',prob:problem});
  }),{problem:fixture.input.problem,worker:workers[0]});
  const record={browser:browser.version(), worker:workers[0], input:fixture.input, ...run};
  writeFileSync(new URL('difficult-case-browser.json.gz',results),gzipSync(JSON.stringify(record,null,2)));
  assert(!run.failure && run.tEnd===fixture.input.problem.tEnd);
  assert(run.frontChecks.minDissipationMargin>=0 && run.frontChecks.maxRHResidual<1e-11);
  console.log('Chromium',record.browser,'t =',run.tEnd,'fronts =',run.finalFronts.length);
} finally {
  await browser.close();
  await server.close();
}
