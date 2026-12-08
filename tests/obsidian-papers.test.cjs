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

test('auto-moves export folder to matched paper directory, handles collisions, and keeps panel/sidecar working',async()=>{
  const window = new JSDOM('<main></main>').window;
  const files = new Map(), folders = new Map(), events = new Map(), notices = [], leaves = {markdown:[],pdf:[]};
  let start, modal;
  class TFile {}
  class TFolder {constructor(path){this.path=path;}}
  class SuggestModal {setPlaceholder(){} open(){modal=this;}}
  class Notice {constructor(text){notices.push(text);}}
  const module = {exports:{}};
  const requireObsidian = name => name === 'obsidian' ? {TFile,SuggestModal,Notice} : require(name);
  new Function('require','module','document',fs.readFileSync('obsidian-plugin/papers.cjs','utf8'))(requireObsidian,module,window.document);
  const ensureFolder = dir => {if (!folders.has(dir)) folders.set(dir, new TFolder(dir));return folders.get(dir);};
  const add = (path, text='', frontmatter) => {
    const dir = path.slice(0, path.lastIndexOf('/'));
    const parent = dir ? ensureFolder(dir) : null;
    const file = Object.assign(new TFile(), {
      path, parent, text, cache:{frontmatter}, extension:path.split('.').at(-1),
      basename:path.split('/').at(-1).replace(/\.md$/,''), stat:{mtime:10,ctime:10,size:text.length}
    });
    files.set(path, file);
    return file;
  };
  const emit = (key,...args) => {for (const fn of events.get(key) ?? []) fn(...args);};
  const on = (group,key,fn) => {const k=group+':'+key;if(!events.has(k))events.set(k,[]);events.get(k).push(fn);};
  const renameFile = async (item, dest) => {
    if (item instanceof TFolder) {
      const oldPrefix = item.path + '/';
      folders.delete(item.path);
      item.path = dest;
      folders.set(dest, item);
      for (const [p, f] of [...files.entries()]) {
        if (p.startsWith(oldPrefix)) {
          const next = dest + '/' + p.slice(oldPrefix.length);
          files.delete(p);
          f.path = next;
          f.parent = ensureFolder(next.slice(0, next.lastIndexOf('/')));
          files.set(next, f);
          emit('vault:rename', f, p);
        }
      }
    } else {
      const old = item.path;
      files.delete(old);
      item.path = dest;
      item.basename = dest.split('/').at(-1).replace(/\.md$/,'');
      item.parent = ensureFolder(dest.slice(0, dest.lastIndexOf('/')));
      files.set(dest, item);
      emit('vault:rename', item, old);
    }
  };
  const vault = {
    on:(n,fn)=>on('vault',n,fn), getFiles:()=>[...files.values()],
    getMarkdownFiles:()=>[...files.values()].filter(f=>f.extension==='md'),
    getAbstractFileByPath:p=>files.get(p) ?? folders.get(p) ?? null,
    cachedRead:async f=>f.text,
    adapter:{read:async()=>{throw Error('missing');}},
    process:async(file,change)=>{file.text=change(file.text);emit('cache:changed',file);}
  };
  const metadataCache = {
    on:(n,fn)=>on('cache',n,fn), getFileCache:f=>f.cache,
    getFirstLinkpathDest:t=>files.get(t) ?? files.get(t+'.md')
  };
  const workspace = {
    on:(n,fn)=>on('workspace',n,fn), onLayoutReady:cb=>{start=cb;},
    getActiveFile:()=>null, getLeavesOfType:t=>leaves[t], openLinkText:async()=>{}
  };
  const plugin = {
    app:{workspace,vault,metadataCache,fileManager:{
      processFrontMatter:async(file,change)=>{file.cache.frontmatter??={};change(file.cache.frontmatter);emit('cache:changed',file);},
      renameFile
    }},
    registerEvent(){}, registerDomEvent(){}, addCommand(){}
  };
  const papers = new module.exports.PaperLinks(plugin);
  papers.start();
  try {
    const pdf = add(PDF_FOLDER+'自适应聚合物网络/Sanoja (YL2NL4FD).pdf');
    const paper = add(PAPER_FOLDER+'自适应聚合物网络/Sanoja 2021.md', '# Sanoja', {
      type:'paper', zotero_attachment:'YL2NL4FD', source_pdf:'[['+pdf.path+']]',
      title:'Why is mechanical fatigue different from toughness in elastomers?'
    });
    const paperView = window.document.createElement('div');
    paperView.innerHTML = '<div class="view-content"></div>';
    window.document.querySelector('main').append(paperView);
    leaves.markdown.push({view:{file:paper, containerEl:paperView}});

    // 1) Export lands in ChatGPT 对话/ and is auto-moved to wiki/papers/自适应聚合物网络/
    const note1 = add(EXPORT_FOLDER+'Fatigue/Fatigue.md', cite('Sanoja (YL2NL4FD).pdf'));
    const side1 = add(EXPORT_FOLDER+'Fatigue/ui/citations.json', JSON.stringify([{file:'Sanoja (YL2NL4FD).pdf', context:true}]));
    emit('vault:create', side1);
    await papers.pending.get(EXPORT_FOLDER+'Fatigue/Fatigue.md');
    assert.equal(note1.path, PAPER_FOLDER+'自适应聚合物网络/Fatigue/Fatigue.md');
    assert.ok(files.has(PAPER_FOLDER+'自适应聚合物网络/Fatigue/ui/citations.json'));
    assert.equal(note1.cache.frontmatter.paper, '[['+PAPER_FOLDER+'自适应聚合物网络/Sanoja 2021]]');
    assert.ok(papers.sidecar(note1), 'sidecar still recognized after moving into wiki/papers/');
    assert.match(paperView.textContent, /Fatigue/);

    // 2) Second export with same folder name collides -> moved to Fatigue 2/Fatigue 2.md
    const note2 = add(EXPORT_FOLDER+'Fatigue/Fatigue.md', 'Discussion about Why is mechanical fatigue different from toughness in elastomers?');
    add(EXPORT_FOLDER+'Fatigue/ui/citations.json', '[]');
    await papers.run(note2);
    assert.equal(note2.path, PAPER_FOLDER+'自适应聚合物网络/Fatigue 2/Fatigue 2.md');
    assert.ok(papers.sidecar(note2), 'colliding export renamed cleanly and retains sidecar');

    // 3) Export placed directly into wiki/papers/... by extension stays put and still gets linked
    const direct = add(PAPER_FOLDER+'自适应聚合物网络/Direct/Direct.md', cite('Sanoja (YL2NL4FD).pdf'));
    add(PAPER_FOLDER+'自适应聚合物网络/Direct/ui/citations.json', JSON.stringify([{file:'Sanoja (YL2NL4FD).pdf', page:3}]));
    await papers.run(direct);
    assert.equal(direct.path, PAPER_FOLDER+'自适应聚合物网络/Direct/Direct.md');
    assert.equal(direct.text, '[['+pdf.path+'#page=3|Sanoja (YL2NL4FD).pdf]]');
    assert.equal(direct.cache.frontmatter.paper, '[['+PAPER_FOLDER+'自适应聚合物网络/Sanoja 2021]]');

    // 4) Unmatched export stays in ChatGPT 对话/ until user chooses paper -> then moves to paper folder
    const manualNote = add(EXPORT_FOLDER+'Manual/Manual.md', 'No citations yet');
    add(EXPORT_FOLDER+'Manual/ui/citations.json', '[]');
    await papers.run(manualNote);
    assert.equal(manualNote.path, EXPORT_FOLDER+'Manual/Manual.md');
    papers.choose(manualNote);
    modal.onChooseSuggestion(paper);
    await papers.pending.get(EXPORT_FOLDER+'Manual/Manual.md');
    assert.equal(manualNote.path, PAPER_FOLDER+'自适应聚合物网络/Manual/Manual.md');
    assert.match(notices.at(-1), /移至 wiki\/papers\/自适应聚合物网络/);
  } finally {papers.stop();window.close();}
});

test('writes/replaces Paper Workbench note directly, preserves handwritten sections, and links citations on paper notes',async()=>{
  const window = new JSDOM('<main></main>').window;
  const files = new Map(), folders = new Map(), events = new Map(), notices = [], trashed = [], opened = [];
  const leaves = {markdown:[], pdf:[]};
  class TFile {}
  class TFolder {constructor(path){this.path=path;}}
  class SuggestModal {setPlaceholder(){} open(){}}
  class Notice {constructor(text){notices.push(text);}}
  const module = {exports:{}};
  const requireObsidian = name => name === 'obsidian' ? {TFile,SuggestModal,Notice} : require(name);
  new Function('require','module','document',fs.readFileSync('obsidian-plugin/papers.cjs','utf8'))(requireObsidian,module,window.document);
  const ensureFolder = dir => {if (!folders.has(dir)) folders.set(dir, new TFolder(dir));return folders.get(dir);};
  const parseFm = text => {
    const m = /^---\n([\s\S]*?)\n---/.exec(text);
    if (!m) return undefined;
    const fm = {};
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
      if (kv) fm[kv[1]] = kv[2].trim().replace(/^"(.*)"$/, '$1');
    }
    return fm;
  };
  const add = (path, text='', fm) => {
    const dir = path.slice(0, path.lastIndexOf('/'));
    const parent = dir ? ensureFolder(dir) : null;
    const file = Object.assign(new TFile(), {
      path, parent, text, binary: typeof text === 'string' ? Buffer.from(text) : text,
      cache:{frontmatter: fm ?? (typeof text === 'string' ? parseFm(text) : undefined)},
      extension:path.split('.').at(-1),
      basename:path.split('/').at(-1).replace(/\.md$/,''), stat:{mtime:10,ctime:10,size:text.length}
    });
    files.set(path, file);
    return file;
  };
  const emit = (key,...args) => {for (const fn of events.get(key) ?? []) fn(...args);};
  const on = (group,key,fn) => {const k=group+':'+key;if(!events.has(k))events.set(k,[]);events.get(k).push(fn);};
  const vault = {
    on:(n,fn)=>on('vault',n,fn), getFiles:()=>[...files.values()],
    getMarkdownFiles:()=>[...files.values()].filter(f=>f.extension==='md'),
    getAbstractFileByPath:p=>files.get(p) ?? folders.get(p) ?? null,
    cachedRead:async f=>f.text,
    readBinary:async f=>f.binary,
    createFolder:async p=>{ensureFolder(p);},
    create:async (p, text)=>{const f = add(p, text);emit('vault:create', f);return f;},
    createBinary:async (p, buf)=>add(p, buf),
    modify:async (f, text)=>{f.text = text;f.cache = {frontmatter: parseFm(text)};emit('vault:modify', f);},
    modifyBinary:async (f, buf)=>{f.binary = buf;},
    trash:async item=>{trashed.push(item.path);},
    adapter:{read:async p=>{const f=files.get(p);if(!f)throw Error('missing');return f.text;}},
    process:async (file, change)=>{file.text = change(file.text);file.cache = {frontmatter: parseFm(file.text)};emit('cache:changed', file);}
  };
  const metadataCache = {
    on:(n,fn)=>on('cache',n,fn), getFileCache:f=>f.cache,
    getFirstLinkpathDest:t=>files.get(t) ?? files.get(t+'.md')
  };
  const workspace = {
    on:(n,fn)=>on('workspace',n,fn), onLayoutReady(){},
    getActiveFile:()=>null, getLeavesOfType:t=>leaves[t],
    openLinkText:async (...args)=>{opened.push(args);}
  };
  const plugin = {
    app:{workspace,vault,metadataCache,fileManager:{processFrontMatter:async()=>{}}},
    registerEvent(){}, registerDomEvent(){}, addCommand(){}
  };
  const papers = new module.exports.PaperLinks(plugin);
  papers.start();
  try {
    const pdf = add(PDF_FOLDER+'自适应聚合物网络/Sanoja (YL2NL4FD).pdf');
    const paperPath = PAPER_FOLDER+'自适应聚合物网络/2026-12-02 - Gabriel E Sanoja - Why is mechanical fatigue.md';
    const paper = add(paperPath, [
      '---',
      'type: "paper"',
      'status: "draft"',
      'zotero_item: "6SK4MUZA"',
      'zotero_attachment: "YL2NL4FD"',
      'source_pdf: "[['+pdf.path+']]"',
      '---',
      '',
      '# 2026-12-02 - Gabriel E Sanoja - Why is mechanical fatigue',
      '',
      '## 研究背景',
      '旧草稿。',
      '',
      '## 我的理解',
      '保留我写的内容。',
      '',
      '## 段落批注',
      '> [!quote] p.1 %%pw:abc%%'
    ].join('\n'));
    // 1) Fresh export lands in ChatGPT 对话/ -> auto-writes into Paper Workbench note, rewrites citations, copies assets to chat-ui/YL2NL4FD/, trashes staging folder
    const exportMd = [
      '---',
      'title: Sanoja 解读',
      'source: https://chatgpt.com/c/sanoja',
      '---',
      '',
      '# Sanoja 解读',
      '',
      '新解读 ' + cite('Sanoja (YL2NL4FD).pdf'),
      '',
      '```chat-ui',
      '{"v":1,"source":"ui/chat-ui-1.json","card":0,"poster":"assets/card-1.png"}',
      '```'
    ].join('\n');
    add(EXPORT_FOLDER+'Sanoja/Sanoja.md', exportMd);
    add(EXPORT_FOLDER+'Sanoja/assets/card-1.png', Buffer.from('PNG'));
    add(EXPORT_FOLDER+'Sanoja/ui/chat-ui-1.json', JSON.stringify({format:'chat-ui-v1',dil:{code:'x'},images:{img:'assets/pic.png'}}));
    const sidecar = add(EXPORT_FOLDER+'Sanoja/ui/citations.json', JSON.stringify([{file:'Sanoja (YL2NL4FD).pdf', page:4}]));
    emit('vault:create', sidecar);
    await papers.pending.get(EXPORT_FOLDER+'Sanoja/Sanoja.md');

    assert.match(paper.text, /zotero_attachment: "YL2NL4FD"/);
    assert.match(paper.text, /chat_ui_key: "YL2NL4FD"/);
    assert.match(paper.text, /新解读 \[\[sources\/literature\/pdf\/自适应聚合物网络\/Sanoja \(YL2NL4FD\)\.pdf#page=4\|Sanoja \(YL2NL4FD\)\.pdf\]\]/);
    assert.match(paper.text, /"source":"chat-ui\/YL2NL4FD\/ui\/chat-ui-1\.json"/);
    assert.match(paper.text, /保留我写的内容/);
    assert.match(paper.text, /%%pw:abc%%/);
    assert.doesNotMatch(paper.text, /旧草稿/);
    assert.ok(files.has(PAPER_FOLDER+'自适应聚合物网络/chat-ui/YL2NL4FD/assets/card-1.png'));
    assert.equal(JSON.parse(files.get(PAPER_FOLDER+'自适应聚合物网络/chat-ui/YL2NL4FD/ui/chat-ui-1.json').text).images.img, 'chat-ui/YL2NL4FD/assets/pic.png');
    assert.deepEqual(trashed, [EXPORT_FOLDER+'Sanoja']);

    // 2) Paper Workbench note written directly by Edge extension -> papers.cjs recognizes chat-ui/YL2NL4FD/ui/citations.json and rewrites citations
    paper.text = paper.text.replace(/\[\[sources\/[^\]]+\]\]/, cite('Sanoja (YL2NL4FD).pdf'));
    papers.states.delete(paper.path);
    const paperSide = files.get(PAPER_FOLDER+'自适应聚合物网络/chat-ui/YL2NL4FD/ui/citations.json');
    emit('vault:modify', paperSide);
    await papers.pending.get(paper.path);
    assert.match(paper.text, /\[\[sources\/literature\/pdf\/自适应聚合物网络\/Sanoja \(YL2NL4FD\)\.pdf#page=4\|Sanoja \(YL2NL4FD\)\.pdf\]\]/);
    assert.equal(papers.states.get(paper.path).targets.get('Sanoja (YL2NL4FD).pdf'), pdf.path + '#page=4');
  } finally {papers.stop();window.close();}
});
