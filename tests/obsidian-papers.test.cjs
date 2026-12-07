const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const PDF_FOLDER = 'sources/literature/pdf/';
const PAPER_FOLDER = 'wiki/papers/';
const EXPORT_FOLDER = 'ChatGPT 对话/';
const sha = 'a'.repeat(64);
const cite = file => '（文件：'+file+'）';

function fixture() {
  const window = new JSDOM('<main></main>').window;
  const files = new Map(), writes = [], opened = [], events = new Map(), notices = [];
  const leaves = {markdown:[],pdf:[]};
  let active, command, modal, start;
  class TFile {}
  class SuggestModal {
    setPlaceholder() {}
    open() {modal = this;}
  }
  class Notice {constructor(text) {notices.push(text);}}
  const module = {exports:{}};
  const requireObsidian = name => name === 'obsidian' ? {TFile,SuggestModal,Notice} : require(name);
  new Function('require','module','document',fs.readFileSync('obsidian-plugin/papers.cjs','utf8'))(requireObsidian,module,window.document);
  const add = (path,text='',frontmatter) => {
    const file = Object.assign(new TFile(),{
      path, text, cache:{frontmatter}, extension:path.split('.').at(-1),
      basename:path.split('/').at(-1).replace(/\.md$/,''), stat:{mtime:10,ctime:10,size:text.length}
    });
    files.set(path,file);
    return file;
  };
  const exported = (name,text,evidence=[]) => {
    add(EXPORT_FOLDER+name+'/ui/citations.json',JSON.stringify(evidence));
    return add(EXPORT_FOLDER+name+'/'+name+'.md',text);
  };
  const emit = (key,...args) => {for (const fn of events.get(key) ?? []) fn(...args);};
  const on = (group,key,fn) => {
    const name = group+':'+key;
    if (!events.has(name)) events.set(name,[]);
    events.get(name).push(fn);
  };
  const show = (file,type='markdown') => {
    active=file;
    const containerEl=window.document.createElement('div');
    containerEl.innerHTML='<div class="view-content"></div>';
    window.document.querySelector('main').append(containerEl);
    leaves[type].push({view:{file,containerEl}});
    emit('workspace:file-open',file);
    return containerEl;
  };
  const store = new Map();
  const workspace = {
    on:(name,fn)=>on('workspace',name,fn), onLayoutReady:callback=>{start=callback;},
    getActiveFile:()=>active,getLeavesOfType:type=>leaves[type],
    openLinkText:async (...args)=>{opened.push(args);}
  };
  const vault = {
    on:(name,fn)=>on('vault',name,fn),getFiles:()=>[...files.values()],
    getMarkdownFiles:()=>[...files.values()].filter(f=>f.extension==='md'),
    getAbstractFileByPath:path=>files.get(path),cachedRead:async file=>file.text,
    adapter:{read:async path=>{if(!store.has(path))throw Error('missing');return JSON.stringify(store.get(path));}},
    process:async (file,change)=>{
      const next=change(file.text);if (next!==file.text) writes.push(file.path);
      file.text=next;emit('cache:changed',file);
    }
  };
  const metadataCache = {
    on:(name,fn)=>on('cache',name,fn),getFileCache:file=>file.cache,
    getFirstLinkpathDest:target=>files.get(target) ?? files.get(target+'.md')
  };
  const plugin = {
    app:{workspace,vault,metadataCache,fileManager:{processFrontMatter:async (file,change)=>{
      writes.push(file.path);file.cache.frontmatter??={};change(file.cache.frontmatter);emit('cache:changed',file);
    }}},
    registerEvent(){},registerDomEvent(){},addCommand:value=>{command=value;}
  };
  const papers = new module.exports.PaperLinks(plugin);
  papers.start();
  return {window,papers,add,exported,show,emit,store,writes,opened,notices,
    load:()=>start(),modal:()=>modal,command:()=>command};
}

test('new exports link a unique Zotero paper and retain evidence-backed PDF locations through a rerun',async()=>{
  const f=fixture();
  try {
    const name='Example (ABCD1234).pdf', alias='Renamed source (ABCD1234).pdf';
    const pdf=f.add(PDF_FOLDER+'Collection/'+name);
    const paper=f.add(PAPER_FOLDER+'Collection/Paper.md','Handwritten paper content',{source_pdf:'[['+pdf.path+']]'});
    const old=f.add(PAPER_FOLDER+'old/Export.md',cite(alias),{source:'https://chatgpt.com/c/example'});
    const code=String.fromCharCode(96);
    const frontmatter='---\ntitle: "'+cite(alias)+'"\n---';
    const text=['# Answer',cite(alias)+cite(alias),'code: '+code+cite(alias)+code,
      code.repeat(3)+'txt',cite(alias),code.repeat(3),'$$',cite(alias),'$$','Unchanged prose.'].join('\n');
    const note=f.exported('Answer',frontmatter+'\n'+text,[{file:alias,quote:'An exact excerpt.'}]);
    f.store.set('.research/index.json',{paths:{[pdf.path]:sha}});
    f.store.set('.research/papers/'+sha+'/document.json',{schemaVersion:2,sha256:sha,blocks:[
      {text:'Prefix. An exact excerpt. Suffix.',sources:[{page:4}],id:'para-4'},
      {text:'A different paragraph.',sources:[{page:2}],id:'para-2'}
    ]});
    const paperView=f.show(paper);
    f.load();
    await f.papers.pending.get(note.path);
    assert.equal(note.cache.frontmatter.paper,'[['+paper.path.replace(/\.md$/,'')+']]');
    const target=pdf.path+'#page=4&chatgpt-block=para-4';
    assert.equal(note.text,frontmatter+'\n'+text.replace(cite(alias)+cite(alias),'[['+target+'|'+alias+']]'));
    const related=paperView.querySelector('.chat-ui-paper-panel a');
    assert.match(paperView.textContent,/相关 ChatGPT 对话/);
    related.click();
    assert.equal(f.opened.at(-1)[0],note.path);
    assert.deepEqual([...new Set(f.writes)],[note.path]);
    assert.equal(paper.text,'Handwritten paper content');
    assert.equal(old.text,cite(alias));
    f.show(old);
    assert.equal(f.command().checkCallback(true),false);
    f.show(note);
    assert.equal(f.command().checkCallback(true),true);
    assert.equal(f.command().checkCallback(false),true);
    await f.papers.pending.get(note.path);
    assert.equal(f.writes.length,2);
    assert.equal(f.notices.at(-1),'已更新论文关联与 PDF 出处');
    const reader=f.show(pdf,'pdf');
    reader.querySelector('.view-content').innerHTML='<div data-pdf-reader-active="true"><section data-reader-block-id="para-4"></section></div>';
    let scrolled=false;
    reader.querySelector('section').scrollIntoView=()=>{scrolled=true;};
    f.window.requestAnimationFrame=fn=>fn();
    await f.papers.openCitation(target,note.path);
    assert.equal(f.opened.at(-1)[0],pdf.path+'#page=4');
    assert.equal(scrolled,true);
  } finally {f.papers.stop();f.window.close();}
});

test('ambiguity prompts for a paper, no page is guessed, and manual selection links only the export',async()=>{
  const f=fixture();
  try {
    const name='Shared (7890ABCD).pdf';
    const pdf=f.add(PDF_FOLDER+name);
    const first=f.add(PAPER_FOLDER+'First.md','first is protected',{zotero_attachment:'7890ABCD'});
    const second=f.add(PAPER_FOLDER+'Second.md','second is protected',{zotero_attachment:'7890ABCD'});
    const note=f.exported('Ambiguous',cite(name),[]);
    const view=f.show(note);
    await f.papers.pending.get(note.path);
    assert.match(view.textContent,/匹配到多篇论文/);
    assert.equal(note.text,'[['+pdf.path+'|'+name+']]');
    assert.equal(note.cache.frontmatter,undefined);
    view.querySelector('button').click();
    assert.deepEqual(f.modal().getSuggestions('second'),[second]);
    f.modal().onChooseSuggestion(second);
    await f.papers.pending.get(note.path);
    assert.equal(note.cache.frontmatter.paper,'[['+second.path.replace(/\.md$/,'')+']]');
    assert.equal(view.querySelector('.chat-ui-paper-panel'),null);
    assert.equal(first.text,'first is protected');
    assert.equal(second.text,'second is protected');
    assert.deepEqual([...new Set(f.writes)],[note.path]);
    const unlocated=f.exported('Missing',cite('Unmirrored (AAAABBBB).pdf'),[]);
    const unresolved=f.show(unlocated);
    await f.papers.pending.get(unlocated.path);
    assert.match(unresolved.textContent,/未找到唯一对应/);
    assert.equal(unlocated.text,cite('Unmirrored (AAAABBBB).pdf'));
  } finally {f.papers.stop();f.window.close();}
});

test('explicit pages produce PDF page links even without a parsed document',async()=>{
  const f=fixture();
  try {
    const name='Plain (00000001).pdf', other='Conflicting (00000002).pdf';
    const pdf=f.add(PDF_FOLDER+name), conflict=f.add(PDF_FOLDER+other);
    const note=f.exported('Pages',cite(name)+' '+cite(other),[{file:name,page:9},{file:other,page:2},{file:other,page:8}]);
    f.show(note);
    await f.papers.pending.get(note.path);
    assert.equal(note.text,'[['+pdf.path+'#page=9|'+name+']] [['+conflict.path+'|'+other+']]');
  } finally {f.papers.stop();f.window.close();}
});
