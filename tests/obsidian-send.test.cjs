const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const {JSDOM}=require('../scripts/i18n-env.cjs');
const ob=require('../extension/obsidian-send.js');
// A folder handle kept in memory, with the File System Access calls writeJob uses.
function folder(name='vault'){const dirs=new Map(),files=new Map();
  return {name,dirs,files,
    async getDirectoryHandle(n,{create=false}={}){if(!dirs.has(n)){if(!create)throw Object.assign(Error('missing'),{name:'NotFoundError'});dirs.set(n,folder(n));}return dirs.get(n);},
    async getFileHandle(n){return {createWritable:async()=>({write:async blob=>files.set(n,blob),close:async()=>{}})};}};}
const at=(root,path)=>path.split('/').reduce((d,p,i,a)=>i===a.length-1?d.files.get(p):d.dirs.get(p),root);
// Both ends of a port: what one side posts, the other side's listeners receive.
function portPair(){const a={listeners:[],gone:[]},b={listeners:[],gone:[]};
  const end=(self,other)=>({postMessage:m=>other.listeners.forEach(f=>f(structuredClone(m))),onMessage:{addListener:f=>self.listeners.push(f)},onDisconnect:{addListener:f=>self.gone.push(f)}});
  return [end(a,b),end(b,a)];}

test('names Chrome refuses are cleaned: format characters, ~, .lnk, cut emoji (user report, 2026-10-20)',()=>{
  // The chat title that failed: Malayalam with the invisible zero-width joiner (U+200D).
  const title='合同审查 റിപ്പോർ‍ട്ട് - 2026-10-20';
  assert.equal(ob.safeSegment(title),'合同审查 റിപ്പോർട്ട് - 2026-10-20');
  assert.equal(ob.safeSegment('a​‌‮﻿b\u0007'),'ab');assert.equal(ob.safeSegment('👨‍👩‍👧 家'),'👨👩👧 家');
  assert.equal(ob.safeSegment('备份~旧版'),'备份～旧版');assert.equal(ob.safeSegment('link.lnk'),'link.lnk_');assert.equal(ob.safeSegment('x.local'),'x.local_');
  const cut=ob.safeSegment('😀'.repeat(100));assert.equal(Array.from(cut).length,90);assert.ok(!/[\ud800-\udfff]/.test(cut.replace(/😀/g,'')),'no half emoji');
});
test('if Chrome still refuses the folder name, a plainer one is used and the note is written',async()=>{
  const vault=folder(),dir=vault.getDirectoryHandle.bind(vault);
  vault.getDirectoryHandle=async(n,o)=>{if(/♪/.test(n))throw Object.assign(Error('Name is not allowed.'),{name:'TypeError'});return dir(n,o);};
  const r=await ob.writeJob(vault,'',{meta:{title:'歌 ♪ 2026'},md:'# 歌 ♪ 2026',files:[]});
  assert.equal(r.name,'歌 _ 2026');assert.equal(await at(vault,'歌 _ 2026/歌 _ 2026.md').text(),'# 歌 ♪ 2026');
});
test('names are safe on Windows; paths cannot leave the chosen folder',()=>{
  assert.equal(ob.safeSegment('a:b/c?. '),'a_b_c_');assert.equal(ob.safeSegment('CON'),'_CON');assert.equal(ob.safeSegment('  ',"ChatGPT"),'ChatGPT');
  assert.equal(ob.safeSegment('x'.repeat(120)).length,90);
  assert.deepEqual(ob.safePath('../..\\Inbox//ChatGPT/./'),['Inbox','ChatGPT']);assert.deepEqual(ob.safePath('assets/card-1.png'),['assets','card-1.png']);
  // A folder inside the vault: the note is opened by name; the vault itself: by vault and path.
  assert.equal(ob.obsidianUrl('a b'),'obsidian://open?file=a%20b');
  assert.equal(ob.obsidianUrl('a b','My Vault','a b/a b.md'),'obsidian://open?vault=My%20Vault&file=a%20b%2Fa%20b.md');
});
test('a long note and files larger than one chunk arrive whole and in order',async()=>{
  const [send,receive]=portPair(),take=ob.receiver();let job=null;receive.onMessage.addListener(m=>{job=take(m)||job;});
  const big=new Uint8Array(ob.CHUNK+12345).map((_,i)=>i%251),md='长'.repeat(200000);
  await ob.sendJob(send,{meta:{title:'T'},md,files:[{path:'assets/big.png',blob:new Blob([big],{type:'image/png'})},{path:'ui/x.json',blob:new Blob(['{}'])},{path:'skip',blob:null}]});
  assert.equal(job.md,md);assert.deepEqual(job.files.map(f=>[f.path,f.blob.size,f.blob.type]),[['assets/big.png',big.length,'image/png'],['ui/x.json',2,'']]);
  assert.deepEqual(new Uint8Array(await job.files[0].blob.arrayBuffer()),big);
});
test('a file that did not arrive whole is refused, not written short',()=>{
  const take=ob.receiver();take({type:'meta',meta:{},md:'',files:[{path:'a.png',type:'image/png',size:10}]});take({type:'chunk',index:0,data:btoa('12345')});
  assert.throws(()=>take({type:'end'}),/没有收全：a\.png/);
});
test('the note and its files land in <folder>/<title>/ as in the ZIP; a second send gets its own folder',async()=>{
  const vault=folder(),job={meta:{title:'化工: 工艺?'},md:'![图](assets/a.png)',files:[{path:'assets/a.png',blob:new Blob(['png'])},{path:'ui/msg-1.json',blob:new Blob(['{}'])}]};
  const first=await ob.writeJob(vault,'Inbox/ChatGPT',job);
  assert.equal(first.notePath,'Inbox/ChatGPT/化工_ 工艺_/化工_ 工艺_.md');assert.equal(first.files,2);assert.deepEqual(first.renamed,[]);
  assert.equal(await at(vault,first.notePath).text(),'![图](assets/a.png)');assert.equal(await at(vault,'Inbox/ChatGPT/化工_ 工艺_/assets/a.png').text(),'png');
  const second=await ob.writeJob(vault,'Inbox/ChatGPT',job);assert.equal(second.name,'化工_ 工艺_ 2');
  const sneaky=await ob.writeJob(vault,'',{meta:{title:'x'},md:'',files:[{path:'../../evil.txt',blob:new Blob(['e'])}]});
  assert.deepEqual(sneaky.renamed,['../../evil.txt → evil.txt']);assert.equal(await at(vault,'x/evil.txt').text(),'e');assert.equal(vault.files.size,0);
});
test('with Obsidian as the export kind, 保存到 Obsidian streams the ZIP\'s Markdown and original images to the relay tab',async()=>{
  const dom=new JSDOM('<div></div>',{url:'https://chatgpt.com/c/chat',runScripts:'outside-only'}),w=dom.window;
  w.fetch=async path=>{if(path==='/api/auth/session')return {ok:true,json:async()=>({accessToken:'t'})};
    if(path.startsWith('/backend-api/conversation/'))return {ok:true,json:async()=>({title:'带图对话',current_node:'a',mapping:{a:{parent:null,children:[],message:{id:'a',author:{role:'assistant'},content:{content_type:'multimodal_text',parts:['看图',{asset_pointer:'file-service://file-IMG'}]}}}}})};
    if(path.startsWith('/backend-api/files/download/'))return {ok:true,json:async()=>({download_url:'/backend-api/estuary/content?id=file-IMG'})};
    return {ok:true,blob:async()=>new w.Blob(['img-bytes'],{type:'image/png'})};};
  const connect=[],opened=[];
  w.chrome={runtime:{sendMessage:async m=>{opened.push(m);return {id:7};},onConnect:{addListener:f=>connect.push(f)}}};
  // jsdom's Blob has no arrayBuffer(); Chrome's does.
  w.Blob.prototype.arrayBuffer??=function(){return new Promise(ok=>{const r=new w.FileReader();r.onload=()=>ok(r.result);r.readAsArrayBuffer(this);});};
  if(!w.crypto.randomUUID)w.crypto.randomUUID=()=>'12345678-aaaa-bbbb-cccc-1234567890ab';
  w.localStorage.setItem('chatExport.exportKind',JSON.stringify('obsidian'));
  for(const f of ['fast-text.js','settings.js','ui-kit.js','obsidian-send.js','fast-content.js'])w.eval(fs.readFileSync(`extension/${f}`,'utf8'));
  const s=w.document.querySelector('[data-archive-owned="fast-text"]').shadowRoot;for(let i=0;i<100&&s.getElementById('preview').disabled;i++)await new Promise(r=>setTimeout(r,5));
  // The sidebar's 导出 is the pill 保存 | 打开; 打开 waits for a saved note.
  assert.equal(s.getElementById('export').textContent,'保存');assert.equal(s.getElementById('export').title,'保存到 Obsidian');assert.ok(!s.getElementById('obsOpen').hidden);assert.ok(s.getElementById('obsOpen').disabled);
  assert.equal(s.getElementById('obsOpen').parentElement,s.getElementById('export').parentElement);
  s.getElementById('export').click();for(let i=0;i<100&&!opened.length;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(opened[0].type,'obsidian:open',s.getElementById('status').textContent);
  // The relay tab connects back with the job id; a port with another name is ignored.
  const [panelEnd,relayEnd]=portPair(),take=ob.receiver();let job=null;
  relayEnd.onMessage.addListener(m=>{job=take(m)||job;if(job&&m.type==='end')relayEnd.postMessage({type:'received'});});
  connect.forEach(f=>f({...panelEnd,name:'obsidian:other'}));connect.forEach(f=>f({...panelEnd,name:`obsidian:${opened[0].job}`}));
  for(let i=0;i<100&&!job;i++)await new Promise(r=>setTimeout(r,5));for(let i=0;i<100&&s.getElementById('export').disabled;i++)await new Promise(r=>setTimeout(r,5));
  assert.ok(job,s.getElementById('status').textContent);assert.match(job.meta.title,/^带图对话/);assert.match(job.md,/看图/);
  const image=job.files.find(f=>/\.png$/.test(f.path));assert.ok(image,JSON.stringify(job.files.map(f=>f.path)));assert.ok(job.md.includes(`](${image.path})`));
  assert.equal(await image.blob.text(),'img-bytes');assert.match(s.getElementById('status').textContent,/正在写进 Obsidian/);
  // Written: the panel says where; 打开 turns on and remembers the note for this chat.
  relayEnd.postMessage({type:'written',path:'01_Inbox/带图对话/带图对话.md',url:'obsidian://open?file=%E5%B8%A6'});
  assert.ok(s.getElementById('status').textContent.includes('已保存到 01_Inbox / 带图对话 / 带图对话.md'));assert.equal(s.getElementById('obsOpen').disabled,false);
  assert.deepEqual(JSON.parse(w.localStorage.getItem('chatExportObsidianNotes')),{chat:'obsidian://open?file=%E5%B8%A6'});
  // 设置 → Obsidian → 笔记文件夹 → 更改… opens the relay page on its own, without a job.
  s.getElementById('obsFolder').click();await new Promise(r=>setTimeout(r,5));assert.equal(opened.at(-1).type,'obsidian:setup');
  dom.window.close();
});
test('saved note links move from the page\'s localStorage to chrome.storage.local once, and new ones are kept there',async()=>{
  const dom=new JSDOM('<div></div>',{url:'https://chatgpt.com/c/chat',runScripts:'outside-only'}),w=dom.window;
  w.fetch=async path=>{if(path==='/api/auth/session')return {ok:true,json:async()=>({accessToken:'t'})};
    return {ok:true,json:async()=>({title:'对话',current_node:'a',mapping:{a:{parent:null,children:[],message:{id:'a',author:{role:'assistant'},content:{content_type:'text',parts:['答']}}}}})};};
  // chrome.storage.local as Chrome keeps it; another tab saved a link for "other" meanwhile.
  const stored={chatExportObsidianNotes:{other:'obsidian://open?file=other'}},changed=[];
  const area={get:async k=>JSON.parse(JSON.stringify(k==null?stored:k in stored?{[k]:stored[k]}:{})),set:async o=>{Object.assign(stored,JSON.parse(JSON.stringify(o)));},remove:async ks=>{for(const k of [].concat(ks))delete stored[k];}};
  w.chrome={runtime:{sendMessage:async()=>({}),onConnect:{addListener(){}}},storage:{local:area,onChanged:{addListener:f=>changed.push(f)}}};
  w.localStorage.setItem('chatExportObsidianNotes',JSON.stringify({chat:'obsidian://open?file=old'}));
  w.localStorage.setItem('chatExport.exportKind',JSON.stringify('obsidian'));
  for(const f of ['fast-text.js','settings.js','ui-kit.js','obsidian-send.js','fast-content.js'])w.eval(fs.readFileSync(`extension/${f}`,'utf8'));
  const s=w.document.querySelector('[data-archive-owned="fast-text"]').shadowRoot;
  for(let i=0;i<100&&s.getElementById('obsOpen').disabled;i++)await new Promise(r=>setTimeout(r,5));
  // The old link opens this chat's note, now from extension storage; the page no longer holds it.
  assert.equal(s.getElementById('obsOpen').disabled,false);assert.equal(w.localStorage.getItem('chatExportObsidianNotes'),null);
  assert.deepEqual(stored.chatExportObsidianNotes,{other:'obsidian://open?file=other',chat:'obsidian://open?file=old'});
  // A link removed in another tab turns 打开 off here too.
  stored.chatExportObsidianNotes={};changed.forEach(f=>f({chatExportObsidianNotes:{newValue:{}}},'local'));
  assert.equal(s.getElementById('obsOpen').disabled,true);
  dom.window.close();
});
test('extension files hold no characters Chrome refuses to load ("isn\'t UTF-8 encoded")',()=>{
  // Noncharacters (U+FDD0–U+FDEF, U+FFFE, U+FFFF) and lone surrogates make Chrome refuse the whole
  // extension; write them as \u escapes in source instead.
  for(const f of fs.readdirSync('extension').filter(f=>/\.(js|html|json|css)$/.test(f))){
    const s=fs.readFileSync(`extension/${f}`,'utf8');
    const bad=[...s].map(c=>c.codePointAt(0)).find(p=>(p>=0xfdd0&&p<=0xfdef)||(p&0xfffe)===0xfffe||(p>=0xd800&&p<=0xdfff)||p===0xfffd);
    assert.equal(bad,undefined,`${f} has U+${bad?.toString(16)}`);
  }
});
test('Obsidian saves live card references in place, their replay data without debug enabled, and static fallback',async()=>{
  const {DEMO}=require('./obsidian-fixture.cjs'), render=require('../extension/dil-render.js'), vm=require('node:vm');
  const dom=new JSDOM('<div></div>',{url:'https://chatgpt.com/c/live',runScripts:'outside-only'}),w=dom.window;
  try {
    const dil={code:DEMO,constants:{},fallbackMarkdown:'fallback'}, raw={title:'交互图表',current_node:'a',mapping:{a:{parent:null,children:[],message:{id:'a',author:{role:'assistant'},content:{content_type:'text',parts:['fallback']},metadata:{model_dil_v2:dil}}}}};
    w.fetch=async path=>({ok:true,json:async()=>path==='/api/auth/session'?{accessToken:'t'}:raw});
    w.ChatExportDilSnapshot=async d=>({segments:render.segments(render.evaluate(d,(code,scope)=>vm.runInNewContext(code,scope))).map(s=>s.kind==='card'?{...s,png:new Uint8Array([137,80,78,71]).buffer,width:300,height:120}:s)});
    w.Blob.prototype.arrayBuffer??=function(){return new Promise(ok=>{const r=new w.FileReader();r.onload=()=>ok(r.result);r.readAsArrayBuffer(this);});};
    const opened=[], connect=[], zipFiles=new Map();
    w.chrome={runtime:{sendMessage:async m=>{opened.push(m);return {id:7};},onConnect:{addListener:f=>connect.push(f)}}};
    w.URL.createObjectURL=()=> 'blob:https://chatgpt.com/test';w.URL.revokeObjectURL=()=>{};
    w.JSZip=class{file(name,data){zipFiles.set(name,data);}async generateAsync(){return new w.Blob(['zip']);}};
    w.localStorage.setItem('chatExport.exportKind',JSON.stringify('obsidian'));
    for(const f of ['fast-text.js','dil-render.js','settings.js','ui-kit.js','obsidian-send.js','fast-content.js'])w.eval(fs.readFileSync(`extension/${f}`,'utf8'));
    const s=w.document.querySelector('[data-archive-owned="fast-text"]').shadowRoot;
    const until=async predicate=>{for(let i=0;i<150&&!predicate();i++)await new Promise(r=>setTimeout(r,5));assert.ok(predicate(),s.getElementById('status').textContent);};
    await until(()=>!s.getElementById('preview').disabled);
    s.getElementById('export').click();await until(()=>opened.length);
    const [panelEnd,relayEnd]=portPair(),take=ob.receiver();let job;
    relayEnd.onMessage.addListener(m=>{job=take(m)||job;if(job&&m.type==='end')relayEnd.postMessage({type:'received'});});
    connect.forEach(f=>f({...panelEnd,name:`obsidian:${opened[0].job}`}));
    await until(()=>job&&!s.getElementById('export').disabled);
    assert.match(job.md,/卡片前的 Markdown\n\n```chat-ui/);
    assert.match(job.md,/两张卡片之间的 Markdown\n\n```chat-ui/);
    assert.match(job.md,/卡片后的 Markdown/);
    const blocks=[...job.md.matchAll(/```chat-ui\n([^\n]+)\n```/g)].map(m=>JSON.parse(m[1]));
    assert.deepEqual(blocks,[{v:1,source:'ui/chat-ui-1.json',card:0,poster:'assets/card-a-1.png'},{v:1,source:'ui/chat-ui-1.json',card:1,poster:'assets/card-a-2.png'}]);
    const vault=folder();const result=await ob.writeJob(vault,'',job);const base=result.name;
    assert.deepEqual(JSON.parse(await at(vault,`${base}/${blocks[0].source}`).text()).dil.code,DEMO);
    for(const {poster} of blocks)assert.ok(at(vault,`${base}/${poster}`));
    assert.ok(!job.files.some(f=>/^ui\/msg-/.test(f.path)), 'debug data stays off');
    s.getElementById('kind').value='zip';s.getElementById('export').click();await until(()=>zipFiles.has('conversation.md')&&!s.getElementById('export').disabled);
    assert.doesNotMatch(zipFiles.get('conversation.md'),/```chat-ui/);
    assert.match(zipFiles.get('conversation.md'),/!\[交互卡片\]\(assets\/card-a-1\.png\)/);
    assert.ok(!zipFiles.has('ui/chat-ui-1.json'));
  } finally {dom.window.close();}
});

test('the copy-adjacent button sends only its answer and prompt, with local PDF evidence and saved feedback',async()=>{
  const dom=new JSDOM('<main></main>',{url:'https://chatgpt.com/c/turns',runScripts:'outside-only'}),w=dom.window;
  try {
    const ordered=[['q1','user','earlier prompt'],['a1','assistant','earlier answer'],['q2','user','selected prompt'],
      ['a2-tools','assistant','tool image commentary'],['a2','assistant','selected answer CITATION'],['q3','user','later prompt'],['a3','assistant','later answer']];
    const pdf='Example (ABCD1234).pdf', mapping={};
    ordered.forEach(([id,role,body],index)=>{
      const next=ordered[index+1]?.[0], parent=ordered[index-1]?.[0] || null;
      const refs=id==='a2'?{content_references:[{matched_text:'CITATION',alt:'（文件：'+pdf+'）',file_name:pdf,page_number:4,quote:'An exact excerpt.'}]}:{};
      mapping[id]={parent,children:next?[next]:[],message:{id,author:{role},content:{parts:[body]},metadata:refs}};
    });
    w.fetch=async path=>{
      assert.doesNotMatch(path,/\/share\/post/);
      return {ok:true,json:async()=>path==='/api/auth/session'?{accessToken:'test'}:{title:'Turn export',current_node:'a3',mapping}};
    };
    const opened=[],connections=[];
    w.chrome={runtime:{sendMessage:async message=>{opened.push(message);return {id:7};},onConnect:{addListener:f=>connections.push(f)}}};
    w.Blob.prototype.arrayBuffer??=function(){return new Promise(ok=>{const r=new w.FileReader();r.onload=()=>ok(r.result);r.readAsArrayBuffer(this);});};
    w.ChatExportResident=true;
    for(const f of ['fast-text.js','settings.js','ui-kit.js','obsidian-send.js','fast-content.js'])
      w.eval(fs.readFileSync('extension/'+f,'utf8'));
    const toolbar='<div><button class="native-action" data-testid="copy-turn-action-button"><svg width="20" height="20"></svg></button><button>rate</button></div>';
    w.document.querySelector('main').innerHTML='<article data-turn="user" data-message-id="q1">'+toolbar+'</article>'+
      '<article data-turn="assistant" data-chatgpt-search-message-ids="a1">'+toolbar+'</article>'+
      '<article id="selected" data-turn-key="t2" data-chatgpt-search-message-ids="a2-tools a2">'+toolbar+'</article>'+
      '<article data-turn-key="t3" data-chatgpt-search-message-ids="a3">'+toolbar+'</article>';
    const until=async predicate=>{for(let i=0;i<150&&!predicate();i++)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(predicate());};
    const copy=w.document.querySelector('#selected [data-testid="copy-turn-action-button"]');
    await until(()=>copy.nextElementSibling.title==='导出到 Obsidian');
    assert.equal(w.document.querySelectorAll('button[data-archive-owned="obsidian-turn"]').length,3);
    const button=copy.nextElementSibling, status=button.nextElementSibling;
    assert.equal(button.className,copy.className);
    assert.equal(status.hidden,true);
    button.click();
    await until(()=>opened.length);
    assert.equal(opened[0].type,'obsidian:open');
    const [panel,relay]=portPair(), take=ob.receiver();
    let job;
    relay.onMessage.addListener(message=>{job=take(message)||job;if(job&&message.type==='end')relay.postMessage({type:'received'});});
    connections.forEach(fn=>fn({...panel,name:'obsidian:'+opened[0].job}));
    await until(()=>job);
    assert.match(status.textContent,/正在写进 Obsidian/);
    for (const text of ['selected prompt','selected answer','tool image commentary',pdf]) assert.ok(job.md.includes(text),text);
    for (const text of ['earlier prompt','earlier answer','later prompt','later answer']) assert.ok(!job.md.includes(text),text);
    const vault=folder();
    const saved=await ob.writeJob(vault,'ChatGPT 对话',job);
    relay.postMessage({type:'written',path:saved.notePath,url:ob.obsidianUrl(saved.name,'Vault',saved.notePath)});
    await until(()=>status.querySelector('a'));
    assert.equal(status.querySelector('a').textContent,'在 Obsidian 中打开');
    assert.match(new URL(status.querySelector('a').href).searchParams.get('file'),/^ChatGPT 对话\//);
    const citations=await at(vault,saved.notePath.replace(/[^/]+$/,'ui/citations.json')).text();
    assert.deepEqual(JSON.parse(citations),[{file:pdf,page:4,quote:'An exact excerpt.'}]);
    const sidebar=w.document.querySelector('[data-archive-owned="fast-text"]').shadowRoot;
    assert.ok([...sidebar.querySelectorAll('#list input')].every(box=>box.checked));
    assert.ok(sidebar.host.hidden);
  } finally {dom.window.close();}
});

test('answer action bar button handles tooltip wrappers, aria-label-only rows, combined turns, and ignores code copy buttons',async()=>{
  const dom=new JSDOM('<main></main>',{url:'https://chatgpt.com/c/rows',runScripts:'outside-only'}),w=dom.window;
  try {
    w.fetch=async path=>({ok:true,json:async()=>path==='/api/auth/session'?{accessToken:'t'}:{title:'Rows',current_node:'a3',mapping:{}}});
    w.chrome={runtime:{sendMessage:async()=>({id:7}),onConnect:{addListener(){}}}};
    w.ChatExportResident=true;
    for(const f of ['fast-text.js','settings.js','ui-kit.js','obsidian-send.js','fast-content.js'])
      w.eval(fs.readFileSync('extension/'+f,'utf8'));
    w.document.querySelector('main').innerHTML=
      // 1) Tooltip-wrapped button with inner icon span
      '<article id="wrapped" data-turn="assistant" data-chatgpt-search-message-ids="a1">' +
        '<pre><button aria-label="Copy"><svg width="16" height="16"></svg></button></pre>' +
        '<div class="action-row">' +
          '<span class="tip"><button class="icon-btn" data-testid="copy-turn-action-button"><span class="inner-box"><svg class="icon-svg" width="18" height="18"></svg></span></button></span>' +
          '<span class="tip"><button class="icon-btn" data-testid="share-turn-action-button"><svg width="18" height="18"></svg></button></span>' +
        '</div>' +
      '</article>' +
      // 2) aria-label-only action bar (no data-testid) + plain data-response-body
      '<div id="ariaOnly" data-turn-key="t2" data-response-body="a2">' +
        '<div class="action-row">' +
          '<button class="icon-btn" aria-label="复制"><svg width="20" height="20"></svg></button>' +
          '<button class="icon-btn" aria-label="朗读"><svg width="20" height="20"></svg></button>' +
          '<button class="icon-btn" aria-label="分享"><svg width="20" height="20"></svg></button>' +
        '</div>' +
      '</div>' +
      // 3) Combined user+assistant turn: must inject into assistant bottom row, NOT user hover row
      '<div id="combined" data-turn-key="t3" data-chatgpt-search-message-ids="q3 a3">' +
        '<div class="user-row"><button class="user-btn" data-testid="copy-turn-action-button"><svg width="16" height="16"></svg></button></div>' +
        '<div class="assistant-row">' +
          '<button class="asst-btn" aria-label="Copy"><svg width="20" height="20"></svg></button>' +
          '<button class="asst-btn" aria-label="Read aloud"><svg width="20" height="20"></svg></button>' +
        '</div>' +
      '</div>';
    const until=async predicate=>{for(let i=0;i<100&&!predicate();i++)await new Promise(r=>setTimeout(r,10));assert.ok(predicate());};
    await until(()=>w.document.querySelectorAll('button[data-archive-owned="obsidian-turn"]').length===3);
    // 1) Inserted as sibling of tooltip wrapper inside .action-row, preserving inner span wrapper
    const b1=w.document.querySelector('#wrapped .action-row > button[data-archive-owned="obsidian-turn"]');
    assert.ok(b1,'button sits directly in flex row after tooltip wrapper');
    assert.equal(b1.firstElementChild.className,'inner-box');
    assert.equal(b1.querySelector('svg').getAttribute('width'),'18');
    assert.equal(w.document.querySelector('#wrapped pre button[data-archive-owned="obsidian-turn"]'),null);
    // 2) Inserted after aria-label="复制" button
    const b2=w.document.querySelector('#ariaOnly .action-row > button[data-archive-owned="obsidian-turn"]');
    assert.ok(b2);
    assert.equal(b2.previousElementSibling.getAttribute('aria-label'),'复制');
    // 3) Inserted in assistant-row, NOT user-row
    assert.equal(w.document.querySelector('#combined .user-row button[data-archive-owned="obsidian-turn"]'),null);
    const b3=w.document.querySelector('#combined .assistant-row > button[data-archive-owned="obsidian-turn"]');
    assert.ok(b3);
    assert.equal(b3.className,'asst-btn');
  } finally {dom.window.close();}
});

test('paperFolder resolves unique paper folder by citation, conversation context, source_pdf key, or DOI/title',async()=>{
  function memDir(entries={}){
    return {
      kind:'directory',
      async getDirectoryHandle(name){if(!(name in entries)||entries[name].kind!=='directory')throw Error('missing');return entries[name];},
      async *entries(){for(const [k,v] of Object.entries(entries))yield [k,v];}
    };
  }
  const memFile=text=>({kind:'file',async getFile(){return {slice:()=>({text:async()=>text})};}});
  const vault=memDir({
    wiki:memDir({
      papers:memDir({
        '自适应聚合物网络':memDir({
          'Sanoja.md':memFile('---\ntype: "paper"\ntitle: "Why is mechanical fatigue different from toughness in elastomers? The role of damage by polymer chain scission"\nzotero_attachment: "YL2NL4FD"\nsource_pdf: "[[sources/literature/pdf/自适应聚合物网络/Sanoja (YL2NL4FD).pdf]]"\n---\n'),
          'Wang.md':memFile('---\ntype: "paper"\ntitle: "Ordered nanoplastic-elastomer networks resolve conflict between softness and stability"\nzotero_attachment: "H49JZ3QH"\ndoi: "10.1038/s41467-026-73807-5"\nsource_pdf: "[[sources/literature/pdf/自适应聚合物网络/Wang (47VMFM3E).pdf]]"\n---\n'),
        }),
        'DEA':memDir({
          'Duduta.md':memFile('---\ntype: "paper"\ntitle: "Realizing the potential of dielectric elastomer artificial muscles"\nzotero_attachment: "9QB2IJV6"\ndoi: "10.1073/pnas.1815053116"\n---\n'),
        }),
      })
    })
  });
  assert.equal(await ob.paperFolder(vault,[{file:'Sanoja (YL2NL4FD).pdf'}]),'wiki/papers/自适应聚合物网络');
  assert.equal(await ob.paperFolder(vault,[{file:'Renamed (47VMFM3E).pdf'}]),'wiki/papers/自适应聚合物网络');
  assert.equal(await ob.paperFolder(vault,[{file:'Duduta (9QB2IJV6).pdf',context:true}]),'wiki/papers/DEA');
  // Ambiguous across two papers -> null
  assert.equal(await ob.paperFolder(vault,[{file:'Sanoja (YL2NL4FD).pdf'},{file:'Duduta (9QB2IJV6).pdf'}]),null);
  // DOI fallback when no PDF citation exists
  assert.equal(await ob.paperFolder(vault,[],{meta:{title:'Notes'},md:'Paper DOI 10.1073/pnas.1815053116 discusses DEA.'}),'wiki/papers/DEA');
  // Exact title fallback when no PDF or DOI exists
  assert.equal(await ob.paperFolder(vault,[],{meta:{title:'Summary'},md:'Discussion of Why is mechanical fatigue different from toughness in elastomers? The role of damage by polymer chain scission.'}),'wiki/papers/自适应聚合物网络');
});

test('writePaperJob replaces existing Paper Workbench note (preserving properties & handwritten notes) and creates new ones from zotero-doc.json',async()=>{
  function rwDir(name='vault', initial={}){
    const dirs=new Map(), files=new Map();
    for(const [k,v] of Object.entries(initial)){
      if(v && v.kind==='directory') dirs.set(k,v);
      else files.set(k, typeof v==='string' ? new Blob([v]) : v);
    }
    return {
      name, kind:'directory', dirs, files,
      async getDirectoryHandle(n,{create=false}={}){
        if(!dirs.has(n)){if(!create)throw Object.assign(Error('missing'),{name:'NotFoundError'});dirs.set(n,rwDir(n));}
        return dirs.get(n);
      },
      async getFileHandle(n,{create=false}={}){
        if(!files.has(n)&&!create)throw Object.assign(Error('missing'),{name:'NotFoundError'});
        return {
          async getFile(){const b=files.get(n);return {slice:()=>({text:async()=>b.text()}),text:async()=>b.text()};},
          async createWritable(){return {write:async blob=>files.set(n,blob),close:async()=>{}};}
        };
      },
      async *entries(){
        for(const [k,v] of dirs) yield [k,v];
        for(const [k,v] of files) yield [k,{kind:'file',async getFile(){return {slice:()=>({text:async()=>v.text()}),text:async()=>v.text()};}}];
      }
    };
  }
  const existingSanoja = [
    '---',
    'type: "paper"',
    'status: "draft"',
    'title: "Why is mechanical fatigue different from toughness in elastomers? The role of damage by polymer chain scission"',
    'display_title: "2026-12-02 - Gabriel E Sanoja - Why is mechanical fatigue different from toughness in elastomers? The role of damage by polymer chain scission"',
    'zotero_item: "6SK4MUZA"',
    'zotero_attachment: "YL2NL4FD"',
    'source_pdf: "[[sources/literature/pdf/自适应聚合物网络/Sanoja 等 - 2021 - Why is mechanical fatigue (YL2NL4FD).pdf]]"',
    'source_sha256: "8fcd47d9e941dcf1bedd787719fe2c0cbfe9e8af6771c4ae49488c386321691d"',
    'source_id: "paper:YL2NL4FD:8fcd47d9e941dcf1"',
    'year: "2021"',
    'journal: "SCIENCE ADVANCES"',
    '---',
    '',
    '# 2026-12-02 - Gabriel E Sanoja - Why is mechanical fatigue different from toughness in elastomers? The role of damage by polymer chain scission',
    '',
    '## 研究背景',
    '',
    '旧草稿内容。',
    '',
    '## 我的理解',
    '',
    '我的手写思考。',
    '',
    '## 段落批注',
    '',
    '> [!quote] [[Sanoja.pdf#page=1|p.1]] %%pw:f0ac4af9ef49%%',
    '荧光法探究牺牲键断裂'
  ].join('\n');
  const manifest = JSON.stringify({
    items: [
      {
        active:true, attachment_key:'YL2NL4FD', parent_key:'6SK4MUZA',
        collection_path:'自适应聚合物网络',
        creators:['Gabriel E Sanoja'], year:'2021', journal:'SCIENCE ADVANCES', doi:'',
        title:'Why is mechanical fatigue different from toughness in elastomers? The role of damage by polymer chain scission',
        destination:'sources/literature/pdf/自适应聚合物网络/Sanoja 等 - 2021 - Why is mechanical fatigue (YL2NL4FD).pdf',
        source_filename:'Sanoja 等 - 2021 - Why is mechanical fatigue.pdf',
        sha256:'8fcd47d9e941dcf1bedd787719fe2c0cbfe9e8af6771c4ae49488c386321691d'
      },
      {
        active:true, attachment_key:'JF8RCGAM', parent_key:'P9999999',
        collection_path:'自适应聚合物网络',
        creators:['Zheqi Chen'], year:'2024', journal:'Nature Materials', doi:'10.1038/example',
        title:'Rubber-glass nanocomposites fabricated using mixed emulsions',
        destination:'sources/literature/pdf/自适应聚合物网络/Chen 等 - 2024 - Rubber-glass (JF8RCGAM).pdf',
        source_filename:'Chen 等 - 2024 - Rubber-glass.pdf',
        sha256:'1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff'
      }
    ]
  });
  const vault = rwDir('Obsidian Vault', {
    wiki: rwDir('wiki', {
      papers: rwDir('papers', {
        '自适应聚合物网络': rwDir('自适应聚合物网络', {
          '2026-12-02 - Gabriel E Sanoja - Why is mechanical fatigue.md': existingSanoja
        })
      })
    }),
    sources: rwDir('sources', {
      literature: rwDir('literature', {
        manifests: rwDir('manifests', {'zotero-doc.json': manifest})
      })
    })
  });
  const exportMd = [
    '---',
    'title: 为什么弹性体的机械疲劳与韧性不同',
    'source: https://chatgpt.com/c/sanoja',
    '---',
    '',
    '# 为什么弹性体的机械疲劳与韧性不同',
    '',
    '## ChatGPT',
    '',
    '新解读内容。',
    '',
    '```chat-ui',
    '{"v":1,"source":"ui/chat-ui-1.json","card":0,"poster":"assets/card-1.png"}',
    '```',
    '',
    '> [!note]- 交互卡片',
    '> ![交互卡片](assets/card-1.png)'
  ].join('\n');
  const job = {
    meta:{title:'为什么弹性体的机械疲劳与韧性不同', source:'https://chatgpt.com/c/sanoja', exportedAt:'2026-12-08T11:00:00.000Z'},
    md:exportMd,
    files:[
      {path:'assets/card-1.png', blob:new Blob(['png'])},
      {path:'ui/chat-ui-1.json', blob:new Blob([JSON.stringify({format:'chat-ui-v1',dil:{code:'x'},images:{a:'assets/img-1.png'}})])},
      {path:'ui/citations.json', blob:new Blob([JSON.stringify([{file:'Sanoja 等 - 2021 - Why is mechanical fatigue.pdf'}])])}
    ]
  };
  // 1) Matches existing Sanoja note via source_filename (even without Zotero key suffix!) and replaces body while keeping properties + handwritten notes
  const t1 = await ob.resolvePaperTarget(vault, [{file:'Sanoja 等 - 2021 - Why is mechanical fatigue.pdf'}], job);
  assert.equal(t1.notePath, 'wiki/papers/自适应聚合物网络/2026-12-02 - Gabriel E Sanoja - Why is mechanical fatigue.md');
  const r1 = await ob.writePaperJob(vault, t1, job);
  assert.equal(r1.replaced, true);
  assert.equal(r1.notePath, t1.notePath);
  const writtenSanoja = await at(vault, t1.notePath).text();
  assert.match(writtenSanoja, /zotero_attachment: "YL2NL4FD"/);
  assert.match(writtenSanoja, /source_id: "paper:YL2NL4FD:8fcd47d9e941dcf1"/);
  assert.match(writtenSanoja, /chat_ui_key: "YL2NL4FD"/);
  assert.match(writtenSanoja, /新解读内容/);
  assert.doesNotMatch(writtenSanoja, /旧草稿内容/);
  assert.match(writtenSanoja, /我的手写思考/);
  assert.match(writtenSanoja, /荧光法探究牺牲键断裂/);
  assert.match(writtenSanoja, /"source":"chat-ui\/YL2NL4FD\/ui\/chat-ui-1\.json"/);
  assert.match(writtenSanoja, /!\[交互卡片\]\(chat-ui\/YL2NL4FD\/assets\/card-1\.png\)/);
  const rewrittenModel = JSON.parse(await at(vault, 'wiki/papers/自适应聚合物网络/chat-ui/YL2NL4FD/ui/chat-ui-1.json').text());
  assert.equal(rewrittenModel.images.a, 'chat-ui/YL2NL4FD/assets/img-1.png');

  // 2) Matches Zotero paper without an existing note -> creates canonical Paper Workbench note under wiki/papers/自适应聚合物网络/
  const t2 = await ob.resolvePaperTarget(vault, [{file:'Chen 等 - 2024 - Rubber-glass (JF8RCGAM).pdf'}], job);
  assert.equal(t2.existingPath, null);
  assert.match(t2.notePath, /^wiki\/papers\/自适应聚合物网络\/\d{4}-\d{2}-\d{2} - Zheqi Chen - Rubber-glass nanocomposites fabricated using mixed emulsions\.md$/);
  const r2 = await ob.writePaperJob(vault, t2, job);
  assert.equal(r2.replaced, false);
  const createdNote = await at(vault, t2.notePath).text();
  assert.match(createdNote, /type: "paper"/);
  assert.match(createdNote, /zotero_item: "P9999999"/);
  assert.match(createdNote, /zotero_attachment: "JF8RCGAM"/);
  assert.match(createdNote, /source_id: "paper:JF8RCGAM:1111222233334444"/);
  assert.match(createdNote, /chat_ui_key: "JF8RCGAM"/);
});
