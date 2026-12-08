// Uses an isolated Chromium profile and an in-memory version of Obsidian's public plugin API.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const {bundle} = require('./build-obsidian.cjs');
const {DEMO, broken} = require('../tests/obsidian-fixture.cjs');
const timeout = 12000;
async function check() {
  const executablePath = process.env.CHROMIUM_BIN || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ui-browser-'));
  let browser;
  try {
    browser = await puppeteer.launch({executablePath, userDataDir:profile, args:['--disable-background-networking','--no-first-run'], timeout});
    const page = await browser.newPage(), consoleErrors = [], requests = [];
    page.on('console', m => {if (m.type()==='error') consoleErrors.push(m.text());});
    page.on('pageerror', e => consoleErrors.push(e.message));
    page.on('request', r => requests.push(r.url()));
    await page.setContent(`<style>
      body{margin:0;background:#ffffff;color:#0d0d0d;--background-primary:#ffffff;--background-primary-alt:#f9f9f9;--background-secondary:#f3f3f3;--background-modifier-border:rgba(13,13,13,.1);--text-normal:#0d0d0d;--text-muted:#5d5d5d}
      body.theme-dark{--color-base-00:#1e1e1e;--background-primary:var(--color-base-00);--background-primary-alt:#242424;--background-secondary:#262626;--background-modifier-border:#363636;--text-normal:#dadada;--text-muted:#b3b3b3;background:var(--background-primary);color:var(--text-normal)}
      .markdown-preview-view{padding:16px}
    </style><div class="markdown-preview-view"><div id="a"></div><div id="b"></div><div id="grid"></div><div id="broken"></div></div>`);
    await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'../obsidian-plugin/styles.css'),'utf8')});
    const model = dil => JSON.stringify({format:'chat-ui-v1', dil});
    const GRID = `DIL.render(__dil.jsx("grid",{columns:2,gap:3},__dil.jsx("grid-item",null,__dil.jsx("box",{gap:2},__dil.jsx("text",{color:"#d56b50"},"EA0.2EA"),__dil.jsx("title",{size:"2xl"},"2700 J/m2"))),__dil.jsx("grid-item",null,__dil.jsx("box",{gap:2},__dil.jsx("text",{color:"#3978bd"},"EA0.5EA"),__dil.jsx("title",{size:"2xl"},"1970 J/m2")))));`;
    await page.evaluate(({runtime, models}) => {
      class TFile {constructor(value) {this.value=value;this.stat={size:value.length};}}
      class Plugin {
        addCommand() {}
        registerEvent() {}
        registerDomEvent() {}
        registerMarkdownCodeBlockProcessor(lang, fn) {window.processBlock=fn;}
        registerMarkdownPostProcessor(fn) {window.processSection=fn;}
      }
      class MarkdownRenderChild {constructor(el){this.containerEl=el;}}
      const module={exports:{}}, require = name => {if(name!=='obsidian') throw Error(name);return {Plugin, MarkdownRenderChild, TFile};};
      new Function('require','module',runtime)(require,module);
      const plugin=new module.exports();
      plugin.app={
        vault:{getAbstractFileByPath:p=>Object.hasOwn(models,p)?new TFile(models[p]):null,cachedRead:async f=>f.value,getResourcePath:f=>f.value,on(){}},
        metadataCache:{on(){}},
        workspace:{on(){},onLayoutReady(){}}
      };
      plugin.onload();
      const original = ['```chat-ui','{"v":1,"source":"ui/chat-ui-2.json","card":0,"poster":"assets/card-broken-1.png"}','```','',
        '> [!note]- Interactive card','> ![Interactive card](assets/card-broken-1.png)','','> [!note]- Card text','> searchable backup','',
        'An ordinary paragraph.','','> [!note]- Card text','> A handwritten note.'].join('\n');
      for (const [id, start, end] of [['poster-backup',4,5],['text-backup',7,8],['unrelated-note',12,13]]) {
        const el=document.createElement('div');el.id=id;el.innerHTML='<div class="callout" data-callout="note">A note</div>';
        document.querySelector('.markdown-preview-view').append(el);
        processSection(el,{sourcePath:'Chat/Note.md',getSectionInfo:()=>({text:original,lineStart:start,lineEnd:end})});
      }
      const ctx={sourcePath:'Chat/Note.md',addChild:c=>c.onload()};
      for (const [id, source, card, poster] of [['a','ui/chat-ui-1.json',0],['b','ui/chat-ui-1.json',1],['grid','chat-ui/YL2NL4FD/ui/chat-ui-3.json',0],['broken','ui/chat-ui-2.json',0,'assets/card-broken-1.png']]) {
        processBlock(JSON.stringify({v:1,source,card,poster}),document.getElementById(id),ctx);
      }
    }, {runtime:bundle(),models:{'Chat/ui/chat-ui-1.json':model({code:DEMO}), 'Chat/ui/chat-ui-2.json':model({code:broken}), 'Chat/chat-ui/YL2NL4FD/ui/chat-ui-3.json':model({code:GRID}), 'Chat/assets/card-broken-1.png':'data:image/png;base64,iVBORw0KGgo='}});
    try {
      await page.waitForFunction(() => ['a','b','grid'].every(id=>document.querySelector(`#${id} iframe`)?.style.visibility === ''), {timeout});
    } catch (e) {throw Error(`${e.message}: ${await page.evaluate(() => document.body.innerText)}\n${consoleErrors.join('\n')}`);}
    let a = await (await page.$('#a iframe')).contentFrame();const b = await (await page.$('#b iframe')).contentFrame();
    const gridFrame = await (await page.$('#grid iframe')).contentFrame();
    assert.equal(await a.$eval('input[type=range]', el => el.value), '5');
    await a.$eval('input[type=range]', el => {el.value = '8';el.dispatchEvent(new Event('input',{bubbles:true}));});
    await a.waitForFunction(() => document.body.textContent.includes('数值：8'), {timeout});
    await b.waitForFunction(() => document.body.textContent.includes('联动：8'), {timeout});
    const chartColors = () => a.$eval('.dil-chart', el=>({
      label:getComputedStyle(el.querySelector('text')).fill, grid:getComputedStyle(el.querySelector('line')).stroke,
      series:getComputedStyle(el.querySelector('rect')).fill, card:getComputedStyle(el.closest('.card')).backgroundColor
    }));
    const light = await chartColors();
    await page.evaluate(()=>document.body.classList.add('theme-dark'));
    await a.waitForFunction(()=>document.documentElement.dataset.theme === 'dark');
    await gridFrame.waitForFunction(()=>document.documentElement.dataset.theme === 'dark');
    const dark = await chartColors();
    assert.notEqual(dark.label,light.label);
    assert.notEqual(dark.grid,light.grid);
    assert.equal(dark.card,'rgb(30, 30, 30)','dark card background matches Obsidian --background-primary');
    assert.equal(dark.series,light.series);
    assert.equal(await page.$eval('#grid iframe', el => getComputedStyle(el).colorScheme), 'dark');
    assert.equal(await gridFrame.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgba(0, 0, 0, 0)');
    // Verify real composited pixels of borderless grid iframe match Obsidian's #1e1e1e background (no #121212 box).
    const gridBox = await (await page.$('#grid iframe')).boundingBox();
    const shot = await page.screenshot({encoding:'base64'});
    const pixels = await page.evaluate(async ({b64, box}) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;canvas.height = img.height;
      const ctx = canvas.getContext('2d');ctx.drawImage(img, 0, 0);
      const scale = img.width / window.innerWidth;
      const at = (x, y) => Array.from(ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3));
      return {
        outer: at(4, Math.max(4, box.y + 4)),
        insideGrid: at(box.x + box.width - 8, box.y + box.height - 8)
      };
    }, {b64: shot, box: gridBox});
    assert.deepEqual(pixels.insideGrid, pixels.outer, `iframe background pixels ${pixels.insideGrid} must match Obsidian note background ${pixels.outer}`);
    assert.equal(await a.$eval('input[type=range]', el=>el.value),'8');
    await page.evaluate(()=>document.body.classList.remove('theme-dark'));
    await a.waitForFunction(()=>document.documentElement.dataset.theme === 'light');
    assert.deepEqual(await chartColors(),light);
    await a.click('button[role=tab]:last-child');
    await a.waitForFunction(() => document.body.textContent.includes('数据视图'), {timeout});
    // Like Obsidian's viewport, detach and reconnect the existing iframe element.
    await page.$eval('#a', el => {const parent=el.parentNode;el.remove();parent.prepend(el);});
    await page.waitForFunction(() => Boolean(document.querySelector('#a iframe')), {timeout});
    a = await (await page.$('#a iframe')).contentFrame();
    await a.waitForFunction(() => document.body.textContent.includes('数值：8') && document.body.textContent.includes('数据视图'), {timeout});
    await page.waitForFunction(() => !document.querySelector('#broken iframe') && document.querySelector('#broken img:not([hidden])'), {timeout});
    assert.equal(await page.$eval('#poster-backup', el=>getComputedStyle(el).display), 'none');
    assert.equal(await page.$eval('#text-backup', el=>getComputedStyle(el).display), 'none');
    assert.notEqual(await page.$eval('#unrelated-note', el=>getComputedStyle(el).display), 'none');
    assert.equal(await page.$eval('#a iframe', el=>el.getAttribute('sandbox')), 'allow-scripts');
    assert.equal(requests.filter(url=>url.includes('example.invalid')).length, 0, 'worker cannot issue external requests');
    console.log('PASS: slider, chart, tabs, sibling state, worker network restriction, viewport reattachment, dark/light switching without resetting the slider, de-duplication and PNG fallback');
  } finally {try {await browser?.close();} finally {fs.rmSync(profile,{recursive:true,force:true});}}
}
check().catch(e=>{console.error(e);process.exitCode=1;});
