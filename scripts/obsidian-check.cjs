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
    await page.setContent(`<div class="markdown-preview-view"><div id="a"></div><div id="b"></div><div id="broken"></div></div>`);
    await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'../obsidian-plugin/styles.css'),'utf8')});
    const model = dil => JSON.stringify({format:'chat-ui-v1', dil});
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
      for (const [id, source, card, poster] of [['a','ui/chat-ui-1.json',0],['b','ui/chat-ui-1.json',1],['broken','ui/chat-ui-2.json',0,'assets/card-broken-1.png']]) {
        processBlock(JSON.stringify({v:1,source,card,poster}),document.getElementById(id),ctx);
      }
    }, {runtime:bundle(),models:{'Chat/ui/chat-ui-1.json':model({code:DEMO}), 'Chat/ui/chat-ui-2.json':model({code:broken}), 'Chat/assets/card-broken-1.png':'data:image/png;base64,iVBORw0KGgo='}});
    try {
      await page.waitForFunction(() => ['a','b'].every(id=>document.querySelector(`#${id} iframe`)?.style.visibility === ''), {timeout});
    } catch (e) {throw Error(`${e.message}: ${await page.evaluate(() => document.body.innerText)}\n${consoleErrors.join('\n')}`);}
    let a = await (await page.$('#a iframe')).contentFrame();const b = await (await page.$('#b iframe')).contentFrame();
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
    const dark = await chartColors();
    assert.notEqual(dark.label,light.label);
    assert.notEqual(dark.grid,light.grid);
    assert.notEqual(dark.card,light.card);
    assert.equal(dark.series,light.series);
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
