'use strict';

const {SuggestModal, TFile, Notice} = require('obsidian');
const EXPORTS = 'ChatGPT 对话/';
const PAPERS = 'wiki/papers/';
const PDFS = 'sources/literature/pdf/';
const SIDECAR = 'ui/citations.json';
const sourceKey = name => /\(([A-Z0-9]{8})\)\.pdf$/i.exec(name)?.[1].toUpperCase();
const positivePage = value => Number.isSafeInteger(value) && value > 0;
const normalized = value => String(value ?? '').normalize('NFC').trim();
const quoteText = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const matchText = value => String(value ?? '').replace(/<[^>]+>/g, '').normalize('NFKC').toLowerCase().replace(/[\s\u00a0]+/g, ' ').trim();
const fileName = path => path.slice(path.lastIndexOf('/') + 1);
const linkTarget = value => typeof value === 'string' ? value.replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0].trim() : '';
const safeTarget = value => !/[[\]|#\r\n]/.test(value);
const sourceName = name => normalized(name.replace(/\\([\\*_~[\]\x60])/g, '$1'));
const fileMarker = /[（(]\s*(?:文件|档案|檔案|ファイル|파일|file|datei|archivo|fichier|arquivo|файл)\s*[:：]\s*([^\r\n]+?\.pdf)[）)]/gi;
const pdfLink = /\[\[(sources\/literature\/pdf\/[^[\]\r\n|]+)\|([^[\]\r\n]+?\.pdf)\]\]/gi;

function prose(markdown, change) {
  let fence, math = false, frontmatter = false;
  return markdown.split(/(\r?\n)/).map((line, i) => {
    if (i % 2) return line;
    if (!i && /^\uFEFF?---[ \t]*$/.test(line)) {frontmatter = true;return line;}
    if (frontmatter) {
      if (/^(---|\.\.\.)[ \t]*$/.test(line)) frontmatter = false;
      return line;
    }
    const content = line.replace(/^(?:[ \t]*>[ \t]?)+/, '');
    const opening = /^\s*(\x60{3,}|~{3,})(.*)$/.exec(content);
    if (fence) {
      if (opening && opening[1][0] === fence[0] && opening[1].length >= fence.length && !opening[2].trim()) fence = undefined;
      return line;
    }
    if (opening) {fence = opening[1];return line;}
    if (/^\s*\x24\x24\s*$/.test(content)) {math = !math;return line;}
    if (math || /^(?: {4}|\t)\S/.test(content)) return line;
    const inline = /(\x60+).*?\1(?!\x60)|(?<!\\)\x24{1,2}[^\x24\n]+\x24{1,2}|\[[^\]]+\]\([^)]+\)/g;
    let out = '', end = 0;
    for (const match of line.matchAll(inline)) {
      out += change(line.slice(end,match.index))+match[0];
      end = match.index+match[0].length;
    }
    return out+change(line.slice(end));
  }).join('');
}

function citationsIn(markdown) {
  const names = new Set();
  prose(markdown, line => {
    for (const match of line.matchAll(fileMarker)) names.add(sourceName(match[1]));
    for (const match of line.matchAll(pdfLink)) names.add(sourceName(match[2]));
    return line;
  });
  return names;
}

function rewriteCitations(markdown, destinations) {
  return prose(markdown, line => {
    const matches = [
      ...Array.from(line.matchAll(fileMarker), match => [match, sourceName(match[1])]),
      ...Array.from(line.matchAll(pdfLink), match => [match, sourceName(match[2])])
    ].sort(([a], [b]) => a.index - b.index);
    let result = '', end = 0, previous = '';
    for (const [match, name] of matches) {
      if (match.index < end) continue;
      const link = destinations.get(name);
      const gap = line.slice(end, match.index);
      if (!link || link !== previous || gap.trim()) result += gap + (link || match[0]);
      previous = link || '';
      end = match.index + match[0].length;
    }
    return result + line.slice(end);
  });
}

function quoteLocation(document, quote) {
  const needle = quoteText(quote);
  if (!needle || !Array.isArray(document?.blocks)) return undefined;
  const blocks = document.blocks.filter(block => block && quoteText(block.text).includes(needle));
  if (blocks.length !== 1) return undefined;
  const block = blocks[0];
  const pages = Array.isArray(block.sources) ? [...new Set(block.sources.map(s => s?.page).filter(positivePage))] : [];
  if (pages.length !== 1 || !/^[a-z0-9_-]{1,128}$/i.test(block.id)) return undefined;
  return {page:pages[0], block:block.id};
}

async function textPage(vault, pdf, quote) {
  if (!vault.adapter?.getBasePath) return undefined;
  const needle = quoteText(quote);
  if (!needle) return undefined;
  const {execFile} = require('node:child_process');
  const {join} = require('node:path');
  const input = join(vault.adapter.getBasePath(), pdf.path);
  const binaries = process.platform === 'darwin'
    ? ['/opt/homebrew/bin/pdftotext','/usr/local/bin/pdftotext','pdftotext'] : ['pdftotext'];
  for (const binary of binaries) {
    const pages = await new Promise(resolve => {
      execFile(binary, ['-enc','UTF-8',input,'-'], {maxBuffer:8 * 1024 * 1024,timeout:10000,windowsHide:true},
        (error, text) => resolve(error ? null : text.split('\f')));
    });
    if (!pages) continue;
    const matches = pages.flatMap((text, i) => quoteText(text).includes(needle) ? [i+1] : []);
    return matches.length === 1 ? {page:matches[0]} : undefined;
  }
}

class PaperLinks {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.states = new Map();
    this.pending = new Map();
    this.panels = new Map();
    this.readerWatches = new Set();
    this.moving = new Set();
  }

  start() {
    const {vault, metadataCache, workspace} = this.app;
    const {plugin} = this;
    plugin.addCommand({
      id:'relink-export', name:'重新识别 ChatGPT 导出的论文与出处',
      checkCallback:checking => {
        const file = workspace.getActiveFile();
        if (!this.sidecar(file)) return false;
        if (!checking) void this.run(file, null, true);
        return true;
      }
    });
    const refresh = () => this.refreshPanels();
    plugin.registerEvent(workspace.on('layout-change',refresh));
    plugin.registerEvent(workspace.on('file-open',file=>{
      if (this.sidecar(file) && !this.states.has(file.path)) void this.run(file);
      refresh();
    }));
    plugin.registerEvent(metadataCache.on('changed',file=>{
      if (this.sidecar(file) && !this.states.has(file.path)) void this.run(file);
      if (file.path.startsWith(PAPERS) || file.path.startsWith(EXPORTS)) refresh();
    }));
    const checkNewExports = () => {
      for (const file of vault.getMarkdownFiles()) {
        if (this.sidecar(file) && !this.states.has(file.path)) void this.run(file);
      }
      refresh();
    };
    plugin.registerEvent(metadataCache.on('resolved',checkNewExports));
    plugin.registerEvent(vault.on('create', created => {
      if (!(created instanceof TFile) || !created.path.endsWith('/' + SIDECAR)) return;
      if (!created.path.startsWith(EXPORTS) && !created.path.startsWith(PAPERS)) return;
      const dir = created.path.slice(0, -(SIDECAR.length + 1));
      const base = dir.slice(dir.lastIndexOf('/') + 1);
      const note = vault.getAbstractFileByPath(dir + '/' + base + '.md');
      if (note instanceof TFile && !this.states.has(note.path) && !this.moving.has(note.path)) {
        void this.run(note);
      }
    }));
    plugin.registerEvent(vault.on('delete',file=>{this.states.delete(file.path);refresh();}));
    plugin.registerEvent(vault.on('rename',(file,oldPath)=>{
      if (this.moving.has(oldPath)) return;
      this.states.delete(oldPath);refresh();
    }));
    const listen = doc => plugin.registerDomEvent(doc,'click',event=>this.followCitation(event),true);
    listen(document);
    plugin.registerEvent(workspace.on('window-open',(_win, opened)=>listen(opened.doc)));
    workspace.onLayoutReady(checkNewExports);
  }

  stop() {
    this.stopped = true;
    for (const panel of this.panels.values()) panel.remove();
    for (const stop of this.readerWatches) stop();
  }

  sidecar(file) {
    if (!(file instanceof TFile) || file.extension !== 'md') return null;
    if (!file.path.startsWith(EXPORTS) && !file.path.startsWith(PAPERS)) return null;
    const parts = file.path.split('/');
    if (parts.length < 3) return null;
    const name = parts.at(-1), dir = parts.at(-2);
    if (name !== dir + '.md') return null;
    const sidecar = this.app.vault.getAbstractFileByPath(file.path.slice(0, -name.length) + SIDECAR);
    return sidecar instanceof TFile ? sidecar : null;
  }

  papers() {
    const {vault, metadataCache} = this.app;
    return vault.getMarkdownFiles().filter(file=>{
      if (!file.path.startsWith(PAPERS) || this.sidecar(file)) return false;
      const fm = metadataCache.getFileCache(file)?.frontmatter;
      return fm && (fm.type === 'paper' || fm.source_pdf || fm.zotero_attachment);
    });
  }

  linkedPaper(file, papers) {
    const cache = this.app.metadataCache;
    const target = linkTarget(cache.getFileCache(file)?.frontmatter?.paper);
    if (!target) return undefined;
    return papers.find(paper=>paper.path === target || paper.path === target+'.md') ??
      papers.find(paper=>paper === cache.getFirstLinkpathDest(target, file.path));
  }

  async run(file, manual, showNotice = false) {
    const running = this.pending.get(file.path);
    if (running) {
      if (!manual && !showNotice) return running;
      await running;
    }
    const path = file.path;
    const task = this.process(file, manual).then(result=>{
      if (!result || this.stopped) return;
      const finalPath = result.path || file.path || path;
      if (finalPath !== path) this.states.delete(path);
      this.states.set(finalPath, result);
      this.refreshPanels();
      if (showNotice) {
        const message = result.moved
          ? '已关联论文并移至 ' + result.moved
          : result.paper ? '已更新论文关联与 PDF 出处' : '请选择要关联的论文';
        new Notice(message);
      }
    }).catch(error=>{
      this.states.set(path, {error:true});
      this.refreshPanels();
      console.error('Chat Intelligent UI: failed to link export', error?.name);
      if (showNotice) new Notice('无法更新 ChatGPT 导出笔记');
    }).finally(()=>{if (this.pending.get(path) === task) this.pending.delete(path);});
    this.pending.set(path, task);
    return task;
  }

  async moveToPaperFolder(file, paper) {
    const {vault, fileManager} = this.app;
    const paperDir = paper.path.includes('/') ? paper.path.slice(0, paper.path.lastIndexOf('/')) : '';
    if (!paperDir || !paperDir.startsWith(PAPERS.slice(0, -1))) return {path: file.path, moved: null};
    const exportDir = file.path.slice(0, file.path.lastIndexOf('/'));
    const currentParent = exportDir.includes('/') ? exportDir.slice(0, exportDir.lastIndexOf('/')) : '';
    if (currentParent === paperDir) return {path: file.path, moved: null};
    const folder = file.parent || vault.getAbstractFileByPath(exportDir);
    if (!folder) return {path: file.path, moved: null};
    const rename = (item, dest) => typeof fileManager?.renameFile === 'function'
      ? fileManager.renameFile(item, dest)
      : typeof vault.rename === 'function' ? vault.rename(item, dest) : null;
    const baseName = exportDir.slice(exportDir.lastIndexOf('/') + 1);
    let targetName = baseName;
    for (let n = 2; vault.getAbstractFileByPath(paperDir + '/' + targetName); n++) {
      targetName = baseName + ' ' + n;
    }
    const targetDir = paperDir + '/' + targetName;
    const oldNotePath = file.path;
    const oldSidecarPath = exportDir + '/' + SIDECAR;
    this.moving.add(oldNotePath);
    this.moving.add(oldSidecarPath);
    this.moving.add(exportDir);
    try {
      const moved = rename(folder, targetDir);
      if (!moved) return {path: oldNotePath, moved: null};
      await moved;
      let finalPath = targetDir + '/' + baseName + '.md';
      if (targetName !== baseName) {
        const renamedPath = targetDir + '/' + targetName + '.md';
        const noteFile = vault.getAbstractFileByPath(finalPath) || file;
        const r2 = rename(noteFile, renamedPath);
        if (r2) {await r2; finalPath = renamedPath;}
      }
      return {path: finalPath, moved: paperDir};
    } finally {
      this.moving.delete(oldNotePath);
      this.moving.delete(oldSidecarPath);
      this.moving.delete(exportDir);
    }
  }

  async process(file, manual) {
    const {vault, metadataCache, fileManager} = this.app;
    const marker = this.sidecar(file);
    if (!marker || !metadataCache.getFileCache(file) || this.stopped) return;
    const [original, evidenceText] = await Promise.all([vault.cachedRead(file),vault.cachedRead(marker)]);
    const raw = JSON.parse(evidenceText);
    if (!Array.isArray(raw)) return;
    const evidence = raw.filter(cite=>typeof cite?.file === 'string' && /\.pdf$/i.test(cite.file));
    const directNames = citationsIn(original);
    const contextNames = new Set();
    for (const cite of evidence) {
      const name = sourceName(cite.file);
      if (cite.context) contextNames.add(name);
      else directNames.add(name);
    }
    const names = new Set([...directNames, ...contextNames]);
    const pdfs = vault.getFiles().filter(pdf=>pdf.path.startsWith(PDFS) && pdf.extension.toLowerCase() === 'pdf');
    const papers = this.papers();
    const sourcePdf = note => {
      const link = linkTarget(metadataCache.getFileCache(note)?.frontmatter?.source_pdf);
      return pdfs.find(pdf=>pdf.path===link) ?? (link ? metadataCache.getFirstLinkpathDest(link,note.path) : null);
    };
    const sources = new Map();
    for (const name of names) {
      const key = sourceKey(name);
      const byName = pdfs.filter(pdf=>normalized(fileName(pdf.path)) === name);
      const candidates = byName.length ? byName : key ? pdfs.filter(pdf=>sourceKey(pdf.path) === key) : [];
      const chosen = manual ? sourcePdf(manual)?.path : undefined;
      const pdf = candidates.length === 1 ? candidates[0] : candidates.find(item=>item.path === chosen);
      if (pdf) sources.set(name, pdf);
    }
    const matchByPdfNames = pdfNames => {
      const found = new Set();
      for (const name of pdfNames) {
        const key = sourceKey(name), pdf = sources.get(name);
        for (const note of papers) {
          const fm = metadataCache.getFileCache(note)?.frontmatter;
          const attachment = normalized(fm?.zotero_attachment).toUpperCase();
          const rawLink = linkTarget(fm?.source_pdf);
          const notePdfName = rawLink ? normalized(fileName(rawLink)) : '';
          const notePdfKey = notePdfName ? sourceKey(notePdfName) : undefined;
          if ((pdf && sourcePdf(note)?.path === pdf.path)
            || (key && (key === attachment || key === notePdfKey))
            || (notePdfName && notePdfName === name)) {
            found.add(note);
          }
        }
      }
      return found;
    };
    let matches = matchByPdfNames(directNames);
    if (!matches.size && contextNames.size) matches = matchByPdfNames(contextNames);
    if (!matches.size) {
      const haystack = matchText(original);
      if (haystack) {
        const byDoi = new Set();
        for (const note of papers) {
          const doi = String(metadataCache.getFileCache(note)?.frontmatter?.doi || '').trim().toLowerCase();
          if (/^10\.\d{4,9}\/\S+/.test(doi) && haystack.includes(doi)) byDoi.add(note);
        }
        if (byDoi.size) matches = byDoi;
        else {
          const byTitle = new Set();
          for (const note of papers) {
            const title = matchText(metadataCache.getFileCache(note)?.frontmatter?.title);
            if (title.length >= 15 && haystack.includes(title)) byTitle.add(note);
          }
          if (byTitle.size) matches = byTitle;
        }
      }
    }
    const paper = manual && papers.includes(manual) ? manual :
      this.linkedPaper(file,papers) ?? (matches.size === 1 ? [...matches][0] : undefined);
    const destinations = new Map(), targets = new Map(), workbench = new Map();
    const getWorkbench = pdf => {
      if (!workbench.has(pdf.path)) workbench.set(pdf.path, this.workbenchDocument(pdf));
      return workbench.get(pdf.path);
    };
    for (const [name,pdf] of sources) {
      if (!safeTarget(pdf.path) || !safeTarget(name)) continue;
      const refs = evidence.filter(cite=>!cite.context && sourceName(cite.file) === name);
      const locations = [];
      for (const ref of refs) {
        const page = positivePage(ref.page) ? ref.page : undefined;
        const quote = typeof ref.quote === 'string' ? ref.quote : '';
        let location;
        if (quote) {
          location = quoteLocation(await getWorkbench(pdf),quote);
          if (!location && !page) location = await textPage(vault,pdf,quote);
        }
        if (page && location?.page !== page) location = {page};
        if (location) locations.push(location);
      }
      const pages = new Set(locations.map(location=>location.page));
      const blocks = new Set(locations.map(location=>location.block).filter(Boolean));
      const page = pages.size === 1 ? [...pages][0] : undefined;
      const block = page && blocks.size === 1 ? [...blocks][0] : undefined;
      const target = pdf.path+(page ? '#page='+page : '')+(block ? '&chatgpt-block='+block : '');
      destinations.set(name,'[['+target+'|'+name+']]');
      targets.set(name,target);
    }
    const updated = rewriteCitations(original,destinations);
    if (this.stopped || this.sidecar(file) !== marker) return;
    if (updated !== original) {
      let applied = false;
      await vault.process(file,current=>{
        if (current !== original || !this.sidecar(file) || this.stopped) return current;
        applied = true;
        return updated;
      });
      if (!applied) throw Error('Export changed during processing');
    }
    if (paper && this.linkedPaper(file,papers) !== paper && this.sidecar(file) && !this.stopped) {
      await fileManager.processFrontMatter(file,fm=>{fm.paper = '[['+paper.path.replace(/\.md$/i,'')+']]';});
    }
    let finalPath = file.path, moved = null;
    if (paper && this.sidecar(file) && !this.stopped) {
      const relocated = await this.moveToPaperFolder(file, paper);
      finalPath = relocated.path;
      moved = relocated.moved;
    }
    return {paper:paper?.path, ambiguous:matches.size > 1, targets, path:finalPath, moved};
  }

  async workbenchDocument(pdf) {
    const adapter = this.app.vault.adapter;
    try {
      const index = JSON.parse(await adapter.read('.research/index.json'));
      const sha = index?.paths?.[pdf.path];
      if (!/^[a-f0-9]{64}$/.test(sha)) return;
      const data = JSON.parse(await adapter.read('.research/papers/'+sha+'/document.json'));
      if (data.schemaVersion === 2 && data.sha256 === sha) return data;
    } catch { /* A PDF can have no Paper Workbench cache. */ }
  }

  choose(file) {
    const candidates = this.papers();
    const select = new SuggestModal(this.app);
    select.setPlaceholder('搜索并选择要关联的论文');
    select.getSuggestions = query => candidates.filter(paper=>paper.path.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    select.renderSuggestion = (paper, el) => {el.textContent = paper.path.slice(PAPERS.length).replace(/\.md$/i,'');};
    select.onChooseSuggestion = paper => {void this.run(file,paper,true);};
    select.open();
  }

  refreshPanels() {
    if (this.stopped) return;
    const {workspace,vault,metadataCache} = this.app;
    const active = new Set();
    for (const leaf of workspace.getLeavesOfType('markdown')) {
      const {file,containerEl} = leaf.view;
      if (!file) continue;
      const state = this.states.get(file.path);
      const notes = file.path.startsWith(PAPERS) && !this.sidecar(file) ? vault.getMarkdownFiles().filter(note=>{
        if (note === file || (!note.path.startsWith(EXPORTS) && !note.path.startsWith(PAPERS))) return false;
        const target = linkTarget(metadataCache.getFileCache(note)?.frontmatter?.paper);
        return target && (target+'.md' === file.path || target === file.path ||
          metadataCache.getFirstLinkpathDest(target,note.path) === file);
      }) : [];
      const linked = state?.paper && vault.getAbstractFileByPath(state.paper);
      const needsPaper = this.sidecar(file) && state && !linked;
      const content = containerEl.querySelector(':scope > .view-content');
      if (!content || (!needsPaper && !notes.length)) continue;
      active.add(leaf);
      let panel = this.panels.get(leaf);
      if (!panel || panel.parentElement !== content) {
        panel?.remove();
        panel = content.ownerDocument.createElement('section');
        panel.className = 'chat-ui-paper-panel';
        this.panels.set(leaf,panel);content.prepend(panel);
      }
      const signature = JSON.stringify([file.path,Boolean(needsPaper),state?.error,state?.ambiguous,notes.map(note=>note.path)]);
      if (panel.dataset.signature === signature) continue;
      panel.dataset.signature = signature;
      panel.replaceChildren();
      if (needsPaper) {
        panel.append(state.error ? '论文关联处理失败。' : state.ambiguous ? '匹配到多篇论文。' : '未找到唯一对应的论文。');
        const button = panel.ownerDocument.createElement('button');
        button.type='button';button.textContent='选择论文';button.onclick=()=>this.choose(file);panel.append(button);
      } else {
        const label = panel.ownerDocument.createElement('strong');
        label.textContent = '相关 ChatGPT 对话';panel.append(label);
        const list = panel.ownerDocument.createElement('ul');
        for (const note of notes.sort((a,b)=>b.stat.ctime-a.stat.ctime)) {
          const item = panel.ownerDocument.createElement('li'), anchor = panel.ownerDocument.createElement('a');
          anchor.className='internal-link';anchor.href=note.path;anchor.textContent=note.basename;
          anchor.onclick=event=>{event.preventDefault();event.stopPropagation();void workspace.openLinkText(note.path,file.path,event.metaKey||event.ctrlKey);};
          item.append(anchor);list.append(item);
        }
        panel.append(list);
      }
    }
    for (const [leaf,panel] of this.panels) {
      if (!active.has(leaf)) {panel.remove();this.panels.delete(leaf);}
    }
  }

  followCitation(event) {
    if (event.button !== 0 || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return;
    const anchor = event.target?.closest?.('a.internal-link');
    const target = anchor?.getAttribute('data-href') || anchor?.getAttribute('href') || '';
    if (!target.startsWith(PDFS) || !/&chatgpt-block=[a-z\d_-]{1,128}$/i.test(target)) return;
    event.preventDefault();event.stopPropagation();
    void this.openCitation(target,this.app.workspace.getActiveFile()?.path || '').catch(console.error);
  }

  async openCitation(target, note) {
    const {workspace, vault} = this.app;
    const [pdf, fragment] = target.split('#');
    if (!pdf.startsWith(PDFS) || !(vault.getAbstractFileByPath(pdf) instanceof TFile)) return;
    const block = /&chatgpt-block=([a-z\d_-]{1,128})$/i.exec(fragment)?.[1];
    await workspace.openLinkText(pdf+(fragment ? '#'+fragment.split('&')[0] : ''),note);
    if (!block || this.stopped) return;
    const leaf = workspace.getLeavesOfType('pdf').find(leaf=>leaf.view.file?.path === pdf);
    const container = leaf?.view.containerEl;
    if (!container) return;
    const win = container.ownerDocument.defaultView;
    const find = () => {
      const paragraph = container.querySelector('[data-pdf-reader-active="true"] [data-reader-block-id="'+block+'"]');
      if (!paragraph) return false;
      paragraph.closest('details')?.setAttribute('open','');
      win.requestAnimationFrame(()=>paragraph.scrollIntoView({block:'center'}));
      return true;
    };
    if (find()) return;
    const observer = new win.MutationObserver(()=>{if (find()) stop();});
    const stop = () => {observer.disconnect();win.clearTimeout(timer);this.readerWatches.delete(stop);};
    const timer = win.setTimeout(stop,4000);
    this.readerWatches.add(stop);
    observer.observe(container,{subtree:true,childList:true,attributes:true,attributeFilter:['data-pdf-reader-active']});
  }
}

module.exports = {PaperLinks};
