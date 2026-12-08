'use strict';

const {SuggestModal, TFile, Notice} = require('obsidian');
const EXPORTS = 'ChatGPT 对话/';
const PAPERS = 'wiki/papers/';
const PDFS = 'sources/literature/pdf/';
const ZOTERO_MANIFEST = 'sources/literature/manifests/zotero-doc.json';
const SIDECAR = 'ui/citations.json';
const PROTECTED_HEADINGS = new Set(['人工复核', 'Human Review', '提问', '我的理解', '段落批注']);
const MY_UNDERSTANDING = '我的理解';
const sourceKey = name => /\(([A-Z0-9]{8})\)\.pdf$/i.exec(name)?.[1].toUpperCase();
const positivePage = value => Number.isSafeInteger(value) && value > 0;
const normalized = value => String(value ?? '').normalize('NFC').trim();
const quoteText = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const matchText = value => String(value ?? '').replace(/<[^>]+>/g, '').normalize('NFKC').toLowerCase().replace(/[\s\u00a0]+/g, ' ').trim();
const stripHtml = value => String(value ?? '').replace(/<[^>]+>/g, '').trim();
const fileName = path => path.slice(path.lastIndexOf('/') + 1);
const linkTarget = value => typeof value === 'string' ? value.replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0].trim() : '';
const safeTarget = value => !/[[\]|#\r\n]/.test(value);
const sourceName = name => normalized(name.replace(/\\([\\*_~[\]\x60])/g, '$1'));
const fileMarker = /[（(]\s*(?:文件|档案|檔案|ファイル|파일|file|datei|archivo|fichier|arquivo|файл)\s*[:：]\s*([^\r\n]+?\.pdf)[）)]/gi;
const pdfLink = /\[\[(sources\/literature\/pdf\/[^[\]\r\n|]+)\|([^[\]\r\n]+?\.pdf)\]\]/gi;
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const localIso = (d = new Date()) => {
  const off = -d.getTimezoneOffset(), sign = off >= 0 ? '+' : '-', abs = Math.abs(off);
  return `${localDate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
};
function pwFileName(name, maxBytes = 220) {
  let s = stripHtml(name).replace(/[\\/:*?"<>|[\]\x00-\x1f]/g, '_').replace(/\s+/g, ' ').replace(/^[ ._]+|[ ._]+$/g, '') || 'Untitled';
  const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  if (enc) {
    while (enc.encode(s).length > maxBytes && s.length > 1) s = Array.from(s).slice(0, -1).join('').replace(/[ ._]+$/, '');
  }
  return s || 'Untitled';
}
function shortKey(input) {
  let h = 2166136261;
  for (const ch of String(input || '')) {h ^= ch.codePointAt(0);h = Math.imul(h, 16777619);}
  return 'p' + (h >>> 0).toString(36);
}
function splitFrontmatter(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  const m = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$))/.exec(clean);
  if (!m) return {raw: '', fmBlock: '', body: clean};
  return {raw: m[0], fmBlock: m[2], body: clean.slice(m[0].length)};
}
function upsertFrontmatter(fmBlock, updates) {
  const lines = fmBlock ? fmBlock.split(/\r?\n/) : [];
  for (const [key, val] of Object.entries(updates)) {
    if (val === undefined || val === null || val === '') continue;
    const formatted = `${key}: ${JSON.stringify(String(val))}`;
    const idx = lines.findIndex(l => new RegExp(`^${key}:[ \\t]*`).test(l));
    if (idx >= 0) lines[idx] = formatted;
    else lines.push(formatted);
  }
  return `---\n${lines.join('\n')}\n---`;
}
function buildPaperFrontmatter(item, displayTitle, paperKey, meta, now = new Date()) {
  const cleanTitle = stripHtml(item.title || displayTitle);
  const sha = String(item.sha256 || '').trim();
  const att = String(item.attachment_key || '').trim();
  const scalar = v => v === null || v === undefined || v === '' ? 'null' : typeof v === 'boolean' || typeof v === 'number' ? String(v) : JSON.stringify(String(v));
  const entries = [
    ['type', 'paper'],
    ['status', 'draft'],
    ['title', cleanTitle],
    ['display_title', displayTitle],
    ['generated_date', localDate(now)],
    ['generated_at', localIso(now)],
    ['zotero_item', item.parent_key || null],
    ['zotero_attachment', att || null],
    ['doi', item.doi || null],
    ['source_pdf', item.destination ? `[[${item.destination}]]` : null],
    ['source_sha256', sha || null],
    ['source_id', sha ? `paper:${att || 'local'}:${sha.slice(0, 16)}` : null],
    ['year', item.year ? String(item.year) : null],
    ['journal', item.journal || null],
    ['issn', item.issn || null],
    ['impact_factor', typeof item.impact_factor === 'number' ? item.impact_factor : null],
    ['impact_factor_year', item.impact_factor_year ? String(item.impact_factor_year) : null],
    ['impact_factor_source', item.impact_factor_source || null],
    ['impact_factor_retrieved_at', item.impact_factor_retrieved_at || null],
    ['supporting_information', []],
    ['reviewed', false],
    ['concepts', []],
    ['materials', []],
    ['methods', []],
    ['phenomena', []],
    ['chat_ui_key', paperKey],
    ...(meta?.source ? [['chatgpt_source', meta.source]] : []),
    ...(meta?.exportedAt ? [['chatgpt_exported_at', meta.exportedAt]] : [])
  ];
  return '---\n' + entries.map(([k, v]) => `${k}: ${Array.isArray(v) ? '[]' : scalar(v)}`).join('\n') + '\n---';
}
function extractProtectedSections(body) {
  const text = String(body || '');
  const headings = [];
  let fence = null, offset = 0;
  for (const rawLine of text.split(/(?<=\n)/)) {
    const line = rawLine.replace(/\r?\n$/, '');
    const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !open[2].trim()) fence = null;
    } else if (open) {
      fence = open[1];
    } else {
      const h = /^(#{1,6})[ \t]+(.+?)[ \t]*#*$/.exec(line);
      if (h) headings.push({level: h[1].length, text: h[2].trim(), index: offset});
    }
    offset += rawLine.length;
  }
  const ranges = [];
  headings.forEach((h, i) => {
    if (!PROTECTED_HEADINGS.has(h.text)) return;
    const next = headings.slice(i + 1).find(c => c.level <= h.level);
    ranges.push([h.index, next ? next.index : text.length]);
  });
  for (const re of [/<!-- user-notes:start -->[\s\S]*?<!-- user-notes:end -->/g, /<!-- intensive-reading:([^:]+):start -->[\s\S]*?<!-- intensive-reading:\1:end -->/g]) {
    for (const m of text.matchAll(re)) ranges.push([m.index, m.index + m[0].length]);
  }
  const merged = [];
  for (const [s, e] of ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const prev = merged.at(-1);
    if (prev && s <= prev[1]) prev[1] = Math.max(prev[1], e);
    else merged.push([s, e]);
  }
  return merged.map(([s, e]) => text.slice(s, e).trimEnd()).filter(Boolean);
}
function rewriteExportMarkdown(md, prefix) {
  const cleanPrefix = String(prefix || '').replace(/^\/+|\/+$/g, '');
  if (!cleanPrefix) return md;
  const withBlocks = String(md || '').replace(/```chat-ui\r?\n([^\r\n]+)\r?\n```/g, (whole, json) => {
    try {
      const block = JSON.parse(json);
      if (typeof block.source === 'string' && block.source.startsWith('ui/')) block.source = `${cleanPrefix}/${block.source}`;
      if (typeof block.poster === 'string' && block.poster.startsWith('assets/')) block.poster = `${cleanPrefix}/${block.poster}`;
      return '```chat-ui\n' + JSON.stringify(block) + '\n```';
    } catch {return whole;}
  });
  return withBlocks.replace(/\]\(((?:assets|files|ui)\/[^)\r\n]+)\)/g, `](${cleanPrefix}/$1)`);
}
function mergePaperNote({existingText, exportMd, target, meta, now = new Date()}) {
  const {body: rawExportBody} = splitFrontmatter(exportMd);
  const cleanedBody = rewriteExportMarkdown(rawExportBody.replace(/^\s*#[ \t]+[^\n]*\r?\n?/, '').trim(), target.assetPrefix);
  if (existingText) {
    const {fmBlock, body: oldBody} = splitFrontmatter(existingText);
    const fm = upsertFrontmatter(fmBlock, {
      chat_ui_key: target.paperKey,
      chatgpt_source: meta?.source,
      chatgpt_exported_at: meta?.exportedAt
    });
    const heading = /^\s*(#[ \t]+[^\n]+)/.exec(oldBody)?.[1] || `# ${target.displayTitle || target.name}`;
    const kept = extractProtectedSections(oldBody);
    const hasMy = kept.some(sec => new RegExp(`^##[ \\t]+${MY_UNDERSTANDING}\\s*$`, 'm').test(sec));
    const tail = kept.length
      ? (hasMy ? kept.join('\n\n') : `## ${MY_UNDERSTANDING}\n\n` + kept.join('\n\n'))
      : `## ${MY_UNDERSTANDING}`;
    return `${fm}\n\n${heading}\n\n${cleanedBody}\n\n${tail}\n`;
  }
  const fm = buildPaperFrontmatter(target.zotero || {}, target.displayTitle || target.name, target.paperKey, meta, now);
  return `${fm}\n\n# ${target.displayTitle || target.name}\n\n${cleanedBody}\n\n## ${MY_UNDERSTANDING}\n`;
}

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
      id:'write-to-paper-note', name:'将当前 ChatGPT 导出写入/替换对应论文笔记',
      checkCallback:checking => {
        const file = workspace.getActiveFile();
        if (!this.standaloneSidecar(file) || typeof vault.modify !== 'function') return false;
        if (!checking) {
          const state = this.states.get(file.path);
          if (state?.target) void this.run(file, state.target, true, {applyToPaper:true});
          else void this.choose(file, {applyToPaper:true});
        }
        return true;
      }
    });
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
      if (this.sidecar(file) && !this.moving.has(file.path)) {
        const prev = this.states.get(file.path);
        const mtime = file.stat?.mtime;
        if (!prev || (mtime && prev.mtime && prev.mtime !== mtime)) void this.run(file);
      }
      if (file.path.startsWith(PAPERS) || file.path.startsWith(EXPORTS)) refresh();
    }));
    const checkNewExports = () => {
      for (const file of vault.getMarkdownFiles()) {
        if (this.sidecar(file) && !this.states.has(file.path)) void this.run(file);
      }
      refresh();
    };
    plugin.registerEvent(metadataCache.on('resolved',checkNewExports));
    const onSidecarChange = (changed, isCreate) => {
      if (!(changed instanceof TFile) || !changed.path.endsWith('/' + SIDECAR)) return;
      if (!changed.path.startsWith(EXPORTS) && !changed.path.startsWith(PAPERS)) return;
      if (this.moving.has(changed.path)) return;
      const chatUiMatch = /^(wiki\/papers(?:\/.+)?)\/chat-ui\/([\w-]{1,64})\/ui\/citations\.json$/.exec(changed.path);
      if (chatUiMatch) {
        const [, folderPath, key] = chatUiMatch;
        const paper = this.findPaperByKey(folderPath, key);
        if (paper && !this.moving.has(paper.path)) {
          this.states.delete(paper.path);
          void this.run(paper);
        }
        return;
      }
      if (!isCreate) return;
      const dir = changed.path.slice(0, -(SIDECAR.length + 1));
      const base = dir.slice(dir.lastIndexOf('/') + 1);
      const note = vault.getAbstractFileByPath(dir + '/' + base + '.md');
      if (note instanceof TFile && !this.states.has(note.path) && !this.moving.has(note.path)) {
        const autoApply = note.path.startsWith(EXPORTS) && typeof vault.modify === 'function';
        void this.run(note, null, false, {autoApply});
      }
    };
    plugin.registerEvent(vault.on('create', created => onSidecarChange(created, true)));
    plugin.registerEvent(vault.on('modify', modified => onSidecarChange(modified, false)));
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

  standaloneSidecar(file) {
    if (!(file instanceof TFile) || file.extension !== 'md') return null;
    if (!file.path.startsWith(EXPORTS) && !file.path.startsWith(PAPERS)) return null;
    const parts = file.path.split('/');
    if (parts.length < 3) return null;
    const name = parts.at(-1), dir = parts.at(-2);
    if (name !== dir + '.md') return null;
    const sidecar = this.app.vault.getAbstractFileByPath(file.path.slice(0, -name.length) + SIDECAR);
    return sidecar instanceof TFile ? sidecar : null;
  }

  paperSidecar(file) {
    if (!(file instanceof TFile) || file.extension !== 'md' || !file.path.startsWith(PAPERS)) return null;
    if (this.standaloneSidecar(file)) return null;
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const key = normalized(fm?.chat_ui_key || fm?.zotero_attachment);
    if (!key) return null;
    const dir = file.path.slice(0, file.path.lastIndexOf('/') + 1);
    const sidecar = this.app.vault.getAbstractFileByPath(dir + 'chat-ui/' + key + '/' + SIDECAR);
    return sidecar instanceof TFile ? sidecar : null;
  }

  sidecar(file) {
    return this.standaloneSidecar(file) || this.paperSidecar(file);
  }

  findPaperByKey(folderPath, key) {
    const {vault, metadataCache} = this.app;
    const targetKey = normalized(key).toUpperCase();
    for (const file of vault.getMarkdownFiles()) {
      const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
      if (dir !== folderPath || this.standaloneSidecar(file)) continue;
      const fm = metadataCache.getFileCache(file)?.frontmatter;
      if (!fm) continue;
      const fmKey = normalized(fm.chat_ui_key || '').toUpperCase();
      const att = normalized(fm.zotero_attachment || '').toUpperCase();
      if (fmKey === targetKey || att === targetKey || shortKey(file.path).toUpperCase() === targetKey) return file;
    }
    return null;
  }

  papers() {
    const {vault, metadataCache} = this.app;
    return vault.getMarkdownFiles().filter(file=>{
      if (!file.path.startsWith(PAPERS) || this.standaloneSidecar(file)) return false;
      const fm = metadataCache.getFileCache(file)?.frontmatter;
      return fm && (fm.type === 'paper' || fm.source_pdf || fm.zotero_attachment);
    });
  }

  async zoteroItems() {
    const {vault} = this.app;
    try {
      const file = vault.getAbstractFileByPath(ZOTERO_MANIFEST);
      const raw = file instanceof TFile ? await vault.cachedRead(file) : await vault.adapter?.read?.(ZOTERO_MANIFEST);
      if (!raw) return [];
      const data = JSON.parse(raw);
      return Array.isArray(data?.items) ? data.items.filter(i => i && i.active === true && i.attachment_key) : [];
    } catch {return [];}
  }

  buildCandidates(paperFiles, items) {
    const {metadataCache} = this.app;
    const byAtt = new Map(), byPdf = new Map(), bySha = new Map(), candidates = [];
    for (const item of items) {
      const att = normalized(item.attachment_key).toUpperCase();
      if (att) byAtt.set(att, item);
      if (item.destination) byPdf.set(normalized(fileName(item.destination)), item);
      if (item.sha256) bySha.set(String(item.sha256).toLowerCase(), item);
    }
    const usedItems = new Set();
    for (const note of paperFiles) {
      const fm = metadataCache.getFileCache(note)?.frontmatter || {};
      const att = normalized(fm.zotero_attachment).toUpperCase();
      const rawLink = linkTarget(fm.source_pdf);
      const spdf = rawLink ? normalized(fileName(rawLink)) : '';
      const sha = String(fm.source_sha256 || '').toLowerCase();
      const zotero = (att && byAtt.get(att)) || (spdf && byPdf.get(spdf)) || (sha && bySha.get(sha)) || null;
      if (zotero) usedItems.add(zotero);
      const dir = note.path.includes('/') ? note.path.slice(0, note.path.lastIndexOf('/')) : PAPERS.slice(0, -1);
      const paperKey = normalized(fm.chat_ui_key || att || zotero?.attachment_key || shortKey(note.path)).replace(/[^A-Za-z0-9_-]/g, '_') || shortKey(note.path);
      candidates.push({
        file: note,
        notePath: note.path,
        folder: dir,
        name: note.basename,
        displayTitle: fm.display_title || note.basename,
        paperKey,
        assetPrefix: 'chat-ui/' + paperKey,
        fm,
        zotero
      });
    }
    const today = localDate();
    for (const item of items) {
      if (usedItems.has(item)) continue;
      const col = normalized(item.collection_path || '').replace(/^\/+|\/+$/g, '');
      const folder = col ? PAPERS + col : PAPERS.slice(0, -1);
      const firstAuthor = (Array.isArray(item.creators) && item.creators[0] ? String(item.creators[0]).trim() : '') || 'Unknown author';
      const title = stripHtml(item.title || normalized(fileName(item.destination || item.source_filename || '')).replace(/\.pdf$/i, '')) || 'Untitled';
      const displayTitle = `${today} - ${firstAuthor} - ${title}`;
      const baseName = pwFileName(displayTitle, 220);
      const notePath = `${folder}/${baseName}.md`;
      const paperKey = normalized(item.attachment_key || shortKey(notePath)).replace(/[^A-Za-z0-9_-]/g, '_') || shortKey(notePath);
      candidates.push({
        file: null,
        notePath,
        folder,
        name: baseName,
        displayTitle,
        paperKey,
        assetPrefix: 'chat-ui/' + paperKey,
        fm: {
          type: 'paper',
          title,
          display_title: displayTitle,
          zotero_attachment: item.attachment_key,
          source_pdf: item.destination ? `[[${item.destination}]]` : '',
          doi: item.doi || '',
          year: item.year ? String(item.year) : '',
          journal: item.journal || ''
        },
        zotero: item
      });
    }
    return candidates;
  }

  linkedPaper(file, papers) {
    const cache = this.app.metadataCache;
    const target = linkTarget(cache.getFileCache(file)?.frontmatter?.paper);
    if (!target) return undefined;
    return papers.find(paper=>paper.path === target || paper.path === target+'.md') ??
      papers.find(paper=>paper === cache.getFirstLinkpathDest(target, file.path));
  }

  async run(file, manual, showNotice = false, options = {}) {
    const running = this.pending.get(file.path);
    if (running) {
      if (!manual && !showNotice && !options.applyToPaper) return running;
      await running;
    }
    const path = file.path;
    const task = this.process(file, manual, options).then(result=>{
      if (!result || this.stopped) return;
      const finalPath = result.path || file.path || path;
      const finalFile = this.app.vault.getAbstractFileByPath(finalPath) || file;
      result.mtime = finalFile?.stat?.mtime;
      if (finalPath !== path) this.states.delete(path);
      this.states.set(finalPath, result);
      this.refreshPanels();
      if (showNotice) {
        const message = result.appliedToPaper
          ? '已写入论文笔记：' + fileName(result.appliedToPaper).replace(/\.md$/i, '')
          : result.moved
            ? '已关联论文并移至 ' + result.moved
            : result.paper ? '已更新论文关联与 PDF 出处' : '请选择要关联的论文';
        new Notice(message);
      }
      if (result.appliedToPaper && (options.applyToPaper || this.app.workspace.getActiveFile()?.path === path)) {
        void this.app.workspace.openLinkText(result.appliedToPaper, '', false);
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

  async ensureFolderPath(dirPath) {
    const {vault} = this.app;
    if (!dirPath || typeof vault.createFolder !== 'function') return;
    let cur = '';
    for (const part of dirPath.split('/').filter(Boolean)) {
      cur = cur ? cur + '/' + part : part;
      if (!vault.getAbstractFileByPath(cur)) {
        try {await vault.createFolder(cur);} catch {}
      }
    }
  }

  async writeIntoPaperNote(exportFile, candidate, updatedMd) {
    const {vault, metadataCache} = this.app;
    if (typeof vault.modify !== 'function' && typeof vault.create !== 'function') return null;
    const exportDir = exportFile.path.slice(0, exportFile.path.lastIndexOf('/'));
    const exportPrefix = exportDir + '/';
    const targetDir = candidate.folder;
    const assetRoot = targetDir + '/' + candidate.assetPrefix;
    await this.ensureFolderPath(targetDir);
    const exportFm = metadataCache.getFileCache(exportFile)?.frontmatter || {};
    const meta = {
      source: typeof exportFm.source === 'string' ? exportFm.source : '',
      exportedAt: new Date().toISOString()
    };
    const siblings = vault.getFiles().filter(f => f.path.startsWith(exportPrefix) && f.path !== exportFile.path);
    siblings.sort((a, b) => (a.path.endsWith('/' + SIDECAR) ? 1 : 0) - (b.path.endsWith('/' + SIDECAR) ? 1 : 0));
    const sidecarDest = assetRoot + '/' + SIDECAR;
    this.moving.add(candidate.notePath);
    this.moving.add(sidecarDest);
    try {
      for (const src of siblings) {
        const rel = src.path.slice(exportPrefix.length);
        const dest = assetRoot + '/' + rel;
        await this.ensureFolderPath(dest.slice(0, dest.lastIndexOf('/')));
        const existingAsset = vault.getAbstractFileByPath(dest);
        if (/^ui\/chat-ui-[\w-]+\.json$/.test(rel) || rel === SIDECAR) {
          let text = await vault.cachedRead(src);
          if (/^ui\/chat-ui-[\w-]+\.json$/.test(rel)) {
            try {
              const model = JSON.parse(text);
              if (model?.images && typeof model.images === 'object') {
                for (const [k, v] of Object.entries(model.images)) {
                  if (typeof v === 'string' && /^(?:assets|files)\//.test(v)) model.images[k] = candidate.assetPrefix + '/' + v;
                }
                text = JSON.stringify(model);
              }
            } catch {}
          }
          if (existingAsset instanceof TFile) await vault.modify(existingAsset, text);
          else await vault.create(dest, text);
        } else if (typeof vault.readBinary === 'function') {
          const buf = await vault.readBinary(src);
          if (existingAsset instanceof TFile && typeof vault.modifyBinary === 'function') await vault.modifyBinary(existingAsset, buf);
          else if (!existingAsset && typeof vault.createBinary === 'function') await vault.createBinary(dest, buf);
          else if (typeof vault.adapter?.writeBinary === 'function') await vault.adapter.writeBinary(dest, buf);
        }
      }
      const existingPaper = candidate.file || vault.getAbstractFileByPath(candidate.notePath);
      const existingText = existingPaper instanceof TFile ? await vault.cachedRead(existingPaper) : '';
      const merged = mergePaperNote({existingText, exportMd: updatedMd, target: candidate, meta});
      if (existingPaper instanceof TFile) await vault.modify(existingPaper, merged);
      else await vault.create(candidate.notePath, merged);
      const exportFolder = exportFile.parent || vault.getAbstractFileByPath(exportDir);
      if (exportFolder && typeof vault.trash === 'function') {
        try {await vault.trash(exportFolder, true);} catch {}
      }
      return candidate.notePath;
    } finally {
      this.moving.delete(candidate.notePath);
      this.moving.delete(sidecarDest);
    }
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

  async process(file, manual, options = {}) {
    const {vault, metadataCache, fileManager} = this.app;
    const isPaperNote = Boolean(this.paperSidecar(file));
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
    const paperFiles = this.papers();
    const zotero = isPaperNote ? [] : await this.zoteroItems();
    const candidates = isPaperNote ? [] : this.buildCandidates(paperFiles, zotero);
    const sourcePdf = note => {
      const link = linkTarget(metadataCache.getFileCache(note)?.frontmatter?.source_pdf);
      return pdfs.find(pdf=>pdf.path===link) ?? (link ? metadataCache.getFirstLinkpathDest(link,note.path) : null);
    };
    const manualFile = manual instanceof TFile ? manual : manual?.file || null;
    const sources = new Map();
    for (const name of names) {
      const key = sourceKey(name);
      const byName = pdfs.filter(pdf=>normalized(fileName(pdf.path)) === name);
      const byKey = key ? pdfs.filter(pdf=>sourceKey(pdf.path) === key) : [];
      const byZoteroSource = zotero
        .filter(item => item.source_filename && normalized(item.source_filename) === name)
        .map(item => pdfs.find(pdf => pdf.path === item.destination))
        .filter(Boolean);
      const foundPdfs = byName.length ? byName : byKey.length ? byKey : byZoteroSource;
      const chosen = manualFile ? sourcePdf(manualFile)?.path : manual?.zotero?.destination;
      const pdf = foundPdfs.length === 1 ? foundPdfs[0] : foundPdfs.find(item=>item.path === chosen);
      if (pdf) sources.set(name, pdf);
    }
    let matchedTarget, ambiguous = false;
    if (!isPaperNote) {
      const matchCandByPdf = (cand, name, key, pdf) => {
        const att = normalized(cand.fm?.zotero_attachment || cand.zotero?.attachment_key).toUpperCase();
        const pdfNames = new Set([
          cand.fm?.source_pdf ? normalized(fileName(linkTarget(cand.fm.source_pdf))) : '',
          cand.zotero?.destination ? normalized(fileName(cand.zotero.destination)) : '',
          cand.zotero?.destination_name ? normalized(fileName(cand.zotero.destination_name)) : '',
          cand.zotero?.source_filename ? normalized(fileName(cand.zotero.source_filename)) : ''
        ].filter(Boolean));
        const keys = new Set([att, ...[...pdfNames].map(sourceKey)].filter(Boolean));
        if (pdf && cand.file && sourcePdf(cand.file)?.path === pdf.path) return true;
        if (pdf && cand.zotero?.destination === pdf.path) return true;
        return (key && keys.has(key)) || pdfNames.has(name);
      };
      const matchByPdfNames = pdfNames => {
        const found = new Set();
        for (const name of pdfNames) {
          const key = sourceKey(name), pdf = sources.get(name);
          for (const cand of candidates) if (matchCandByPdf(cand, name, key, pdf)) found.add(cand);
        }
        return found;
      };
      let matches = matchByPdfNames(directNames);
      if (!matches.size && contextNames.size) matches = matchByPdfNames(contextNames);
      if (!matches.size) {
        const haystack = matchText(original);
        if (haystack) {
          const byDoi = new Set();
          for (const cand of candidates) {
            const doi = String(cand.fm?.doi || cand.zotero?.doi || '').trim().toLowerCase();
            if (/^10\.\d{4,9}\/\S+/.test(doi) && haystack.includes(doi)) byDoi.add(cand);
          }
          if (byDoi.size) matches = byDoi;
          else {
            const byTitle = new Set();
            for (const cand of candidates) {
              const title = matchText(cand.fm?.title || cand.zotero?.title);
              if (title.length >= 15 && haystack.includes(title)) byTitle.add(cand);
            }
            if (byTitle.size) matches = byTitle;
            else {
              const byAuthorYear = new Set();
              for (const cand of candidates) {
                const year = String(cand.fm?.year || cand.zotero?.year || '').trim();
                const firstCreator = Array.isArray(cand.zotero?.creators) && cand.zotero.creators[0]
                  ? String(cand.zotero.creators[0]).trim()
                  : (cand.displayTitle?.split(' - ')[1] || '').trim();
                const last = firstCreator.split(/\s+/).at(-1)?.toLowerCase() || '';
                if (!year || !/^\d{4}$/.test(year) || last.length < 3) continue;
                if (!new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(haystack) || !haystack.includes(year)) continue;
                const journal = matchText(cand.fm?.journal || cand.zotero?.journal || '');
                const titleWords = matchText(cand.fm?.title || cand.zotero?.title || '').split(/[^a-z0-9]+/).filter(w => w.length >= 6);
                const wordHits = titleWords.filter(w => haystack.includes(w)).length;
                if ((journal.length >= 5 && haystack.includes(journal)) || wordHits >= 2) byAuthorYear.add(cand);
              }
              if (byAuthorYear.size) matches = byAuthorYear;
            }
          }
        }
      }
      ambiguous = matches.size > 1;
      const manualCand = manual
        ? (manual instanceof TFile ? candidates.find(c => c.file === manual) : candidates.find(c => c.notePath === manual.notePath) || manual)
        : undefined;
      const linked = this.linkedPaper(file, paperFiles);
      const linkedCand = linked ? candidates.find(c => c.file === linked) : undefined;
      matchedTarget = manualCand ?? linkedCand ?? (matches.size === 1 ? [...matches][0] : undefined);
    }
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
    if (isPaperNote) {
      return {paper:file.path, isPaperNote:true, ambiguous:false, targets, path:file.path};
    }
    if (matchedTarget && (options.applyToPaper || options.autoApply) && !this.stopped) {
      const writtenPath = await this.writeIntoPaperNote(file, matchedTarget, updated);
      if (writtenPath) {
        return {paper:writtenPath, appliedToPaper:writtenPath, isPaperNote:true, ambiguous:false, targets, path:writtenPath};
      }
    }
    const paper = matchedTarget?.file;
    if (paper && this.linkedPaper(file,paperFiles) !== paper && this.sidecar(file) && !this.stopped) {
      await fileManager.processFrontMatter(file,fm=>{fm.paper = '[['+paper.path.replace(/\.md$/i,'')+']]';});
    }
    let finalPath = file.path, moved = null;
    if (paper && this.sidecar(file) && !this.stopped) {
      const relocated = await this.moveToPaperFolder(file, paper);
      finalPath = relocated.path;
      moved = relocated.moved;
    }
    return {paper:paper?.path || matchedTarget?.notePath, target:matchedTarget, ambiguous, targets, path:finalPath, moved};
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

  choose(file, options = {}) {
    const canWrite = typeof this.app.vault.modify === 'function';
    const select = new SuggestModal(this.app);
    select.setPlaceholder(options.applyToPaper ? '搜索并选择要写入/替换的论文笔记' : '搜索并选择要关联的论文');
    if (canWrite && options.applyToPaper) {
      let candidates = this.buildCandidates(this.papers(), []);
      void this.zoteroItems().then(items => {candidates = this.buildCandidates(this.papers(), items);});
      select.getSuggestions = query => {
        const q = query.trim().toLocaleLowerCase();
        return candidates.filter(c => (c.notePath + ' ' + c.displayTitle).toLocaleLowerCase().includes(q));
      };
      select.renderSuggestion = (cand, el) => {
        el.textContent = cand.notePath.slice(PAPERS.length).replace(/\.md$/i, '') + (cand.file ? '' : '（新建论文笔记）');
      };
      select.onChooseSuggestion = cand => {void this.run(file, cand, true, {applyToPaper: true});};
      select.open();
      return;
    }
    const candidates = this.papers();
    select.getSuggestions = query => candidates.filter(paper=>paper.path.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    select.renderSuggestion = (paper, el) => {el.textContent = paper.path.slice(PAPERS.length).replace(/\.md$/i,'');};
    select.onChooseSuggestion = paper => {void this.run(file,paper,true,options);};
    select.open();
  }

  refreshPanels() {
    if (this.stopped) return;
    const {workspace,vault,metadataCache} = this.app;
    const canWritePaper = typeof vault.modify === 'function';
    const active = new Set();
    for (const leaf of workspace.getLeavesOfType('markdown')) {
      const {file,containerEl} = leaf.view;
      if (!file) continue;
      const state = this.states.get(file.path);
      const isStandalone = Boolean(this.standaloneSidecar(file));
      const notes = file.path.startsWith(PAPERS) && !isStandalone ? vault.getMarkdownFiles().filter(note=>{
        if (note === file || (!note.path.startsWith(EXPORTS) && !note.path.startsWith(PAPERS))) return false;
        const target = linkTarget(metadataCache.getFileCache(note)?.frontmatter?.paper);
        return target && (target+'.md' === file.path || target === file.path ||
          metadataCache.getFirstLinkpathDest(target,note.path) === file);
      }) : [];
      const linked = state?.paper && (vault.getAbstractFileByPath(state.paper) || state?.target);
      const needsPaper = isStandalone && state && !linked;
      const canApply = isStandalone && canWritePaper && state && linked;
      const content = containerEl.querySelector(':scope > .view-content');
      if (!content || (!needsPaper && !canApply && !notes.length)) continue;
      active.add(leaf);
      let panel = this.panels.get(leaf);
      if (!panel || panel.parentElement !== content) {
        panel?.remove();
        panel = content.ownerDocument.createElement('section');
        panel.className = 'chat-ui-paper-panel';
        this.panels.set(leaf,panel);content.prepend(panel);
      }
      const signature = JSON.stringify([file.path,Boolean(needsPaper),Boolean(canApply),state?.paper,state?.error,state?.ambiguous,notes.map(note=>note.path)]);
      if (panel.dataset.signature === signature) continue;
      panel.dataset.signature = signature;
      panel.replaceChildren();
      if (needsPaper) {
        panel.append(state.error ? '论文关联处理失败。' : state.ambiguous ? '匹配到多篇论文。' : '未找到唯一对应的论文。');
        const button = panel.ownerDocument.createElement('button');
        button.type='button';button.textContent=canWritePaper ? '选择论文并写入' : '选择论文';
        button.onclick=()=>this.choose(file, canWritePaper ? {applyToPaper:true} : {});
        panel.append(button);
      } else if (canApply) {
        const paperLabel = fileName(state.paper).replace(/\.md$/i, '');
        panel.append('已识别论文：' + paperLabel);
        const applyBtn = panel.ownerDocument.createElement('button');
        applyBtn.type='button';applyBtn.textContent='写入/替换论文笔记';
        applyBtn.onclick=()=>{void this.run(file, state.target || vault.getAbstractFileByPath(state.paper), true, {applyToPaper:true});};
        const pickBtn = panel.ownerDocument.createElement('button');
        pickBtn.type='button';pickBtn.textContent='换一篇';
        pickBtn.onclick=()=>this.choose(file, {applyToPaper:true});
        panel.append(applyBtn, pickBtn);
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
