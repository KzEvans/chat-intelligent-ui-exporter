'use strict';
const {Plugin, MarkdownRenderChild, TFile} = require('obsidian');
const {PaperLinks} = require('./papers.cjs');
// Replaced at build time with the renderer used by the extension's HTML export.
const RUNTIME = '__CHAT_UI_RUNTIME__';
const MODEL = /^(?:chat-ui\/[\w-]{1,64}\/)?ui\/chat-ui-[\w-]{1,64}\.json$/;
const POSTER = /^(?:chat-ui\/[\w-]{1,64}\/)?assets\/card-[\w-]{1,100}\.png$/;
const ASSET = /^(?:chat-ui\/[\w-]{1,64}\/)?(?:assets|files)\/[\p{L}\p{N}_. -]+\.(?:png|jpe?g|gif|webp|svg|avif)$/iu;
const MAX_MODEL = 8 * 1024 * 1024, MAX_IMAGE = 16 * 1024 * 1024;
const safeScript = text => text.replace(/<\/script/gi, '<\\/script');

const FRAME_CSS = `
html,body{margin:0;background:transparent;color-scheme:light}
html[data-theme=dark]{color-scheme:dark}
[data-theme=dark] .dil-root.live{color:var(--obs-text,#dadada)}
[data-theme=dark] .live :is(.card,.input,.select,.select-input,.cite-list,.bq,.cb-box,.rb){
  border-color:var(--obs-border,#363636)
}
[data-theme=dark] .live .card{background:var(--obs-bg,#1e1e1e);color:var(--obs-text,#dadada)}
[data-theme=dark] .live :is(.input,.select,.select-input,.cite-list){background:var(--obs-control-bg,#262626);color:var(--obs-text,#dadada)}
[data-theme=dark] .live :is(.codeblk,.img-ph,code,.badge,.cite,.btn-secondary,.seg-opt.on){background:var(--obs-bg-code,#262626);color:var(--obs-text,#dadada)}
[data-theme=dark] .live .codeblk code{background:none}
[data-theme=dark] .live :is(.caption,.bq,.c-secondary,.chart-data,.widget){color:var(--obs-text-muted,#b3b3b3)}
[data-theme=dark] .live :is(.c-tertiary,.slider-marks){color:var(--obs-text-faint,#888888)}
[data-theme=dark] .live :is(.link,.c-accent,.c-info,.btn-tone-info){color:var(--obs-accent,#8ab4f8)}
[data-theme=dark] .live :is(.c-success,.b-success,.btn-tone-success){color:#9cdb9d}
[data-theme=dark] .live :is(.c-warning,.b-warning,.btn-tone-warning){color:#ffc397}
[data-theme=dark] .live :is(.c-danger,.b-danger,.btn-tone-danger){color:#ffa8a8}
[data-theme=dark] .live .btn-primary{background:var(--obs-accent-bg,#8ab4f8);color:var(--obs-on-accent,#1e1e1e)}
[data-theme=dark] .live :is(.btn-primary.btn-tone-success,.btn-primary.btn-tone-warning,.btn-primary.btn-tone-danger){color:#1e1e1e}
[data-theme=dark] .live .btn-outline{background:var(--obs-bg,#1e1e1e);color:var(--obs-text,#dadada);border-color:var(--obs-border,#363636)}
[data-theme=dark] .live .btn-ghost{color:var(--obs-text,#dadada)}
[data-theme=dark] .live button.seg-opt:not(.on):hover{color:var(--obs-text,#dadada)}
[data-theme=dark] .live :is(.cb-box.on,.rb-dot){background:var(--obs-accent-bg,#8ab4f8);color:var(--obs-on-accent,#1e1e1e)}
[data-theme=dark] .live :is(.rb.on,.cb-box.on){border-color:var(--obs-accent-bg,#8ab4f8)}
[data-theme=dark] .live :is(.tbl th,.tbl td,.hr){border-color:var(--obs-border,#363636)}
[data-theme=dark] .live :is(.slider,.slider-input){background:var(--obs-bg-secondary,#2c2c2c)}
[data-theme=dark] .live :is(.slider-thumb){background:var(--obs-text,#dadada);border-color:var(--obs-border,#363636)}
[data-theme=dark] .live .slider-input::-webkit-slider-thumb{background:var(--obs-text,#dadada);border-color:var(--obs-border,#363636)}
[data-theme=dark] .live .slider-input::-moz-range-thumb{background:var(--obs-text,#dadada);border-color:var(--obs-border,#363636)}
[data-theme=dark] .live :is(.slider-input,button,a):focus-visible{outline:2px solid var(--obs-accent,#8ab4f8)}
[data-theme=dark] .dil-chart text{fill:var(--obs-text,#dadada)}
[data-theme=dark] .dil-chart line{stroke:var(--obs-border,#363636)}
[data-theme=dark] .dil-chart path[stroke="#fff"]{stroke:var(--obs-bg,#1e1e1e)}
[data-theme=dark] .live [style*="border:1px solid rgba(13,13,13"]{border-color:var(--obs-border,#363636)!important}
[data-theme=dark] .live :is([style*="background:#fff;"],[style$="background:#fff"]){background:var(--obs-bg-alt,#242424)!important}
[data-theme=dark] .live :is([style*="background:#f9f9f9"],[style*="background:#f3f3f3"]){background:var(--obs-bg-secondary,#262626)!important}
[data-theme=dark] .live [style*="background:#def3e5"]{background:#253c31!important}
[data-theme=dark] .live [style*="background:#fff0f0"]{background:#452c31!important}
[data-theme=dark] .live [style*="background:#fdf5f1"]{background:#423326!important}
[data-theme=dark] .live [style*="background:#e8f1fe"]{background:#24384c!important}
[data-theme=dark] .live svg:not(.dil-chart) [fill="#0d0d0d"]{fill:var(--obs-text,#dadada)}
[data-theme=dark] .live svg:not(.dil-chart) [stroke="#0d0d0d"]{stroke:var(--obs-text,#dadada)}
.live a[data-file-citation]{text-decoration:underline;cursor:pointer}
`;

// This code, not the exported model, is loaded into an opaque-origin iframe.
function startFrame(runtime) {
  addEventListener('message', e => {
    if (e.source === parent && e.data?.type === 'dil:theme') {
      const root = document.documentElement;
      root.dataset.theme = e.data.dark ? 'dark' : 'light';
      if (e.data.vars && typeof e.data.vars === 'object') {
        for (const [k, v] of Object.entries(e.data.vars)) {
          if (/^--obs-[a-z-]+$/.test(k) && typeof v === 'string' && v.length <= 128) root.style.setProperty(k, v);
        }
      }
    }
  });
  addEventListener('message', function boot(e) {
    if (e.source !== parent || e.data?.type !== 'dil:init') return;
    removeEventListener('message', boot);
    try {
      const url = URL.createObjectURL(new Blob([runtime, '\nChatExportDilRender.bootWorker(self);'], {type:'text/javascript'}));
      let worker;
      try {worker = new Worker(url);} finally {URL.revokeObjectURL(url);}
      ChatExportDilRender.mountLive(e.data, document, parent, worker);
    } catch {parent.postMessage({type:'dil:error'}, '*');}
  });
  parent.postMessage({type:'dil:hello'}, '*');
}
function frameDoc(nonce) {
  const policy = `default-src 'none'; script-src 'nonce-${nonce}' 'unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>${FRAME_CSS}</style><div id="root"></div><script nonce="${nonce}">${safeScript(RUNTIME)}\n(${startFrame})(${safeScript(JSON.stringify(RUNTIME))});</script>`;
}
function readBlock(source) {
  const data = JSON.parse(source);
  if (!data || data.v !== 1 || typeof data.source !== 'string' || !MODEL.test(data.source) || !Number.isInteger(data.card) || data.card < 0 || data.card > 255 || (data.poster !== undefined && (typeof data.poster !== 'string' || !POSTER.test(data.poster)))) throw Error('Invalid chat-ui block');
  return data;
}
// Titles from the exporter's locale packs. A legacy backup is only recognized when
// immediately after a valid chat-ui fence, with exactly the same poster path.
const CARD_TITLES = new Set(['Interactive card','Interaktive Karte','Tarjeta interactiva','Carte interactive','対話型カード','대화형 카드','Cartão interativo','Интерактивная карточка','交互卡片','互動卡片']);
const TEXT_TITLES = new Set(['Card text','Text der Karte','Texto de la tarjeta','Texte de la carte','カードのテキスト','카드 텍스트','Texto do cartão','Текст карточки','卡片文字']);
function backupSections(text) {
  const lines = text.split(/\r?\n/), out = new Map();
  const next = i => {while (i < lines.length && !lines[i].trim()) i++;return i;};
  const title = (i, known) => known.has(/^> \[!note\]- (.+)$/.exec(lines[i] || '')?.[1].trim());
  for (let i = 0; i < lines.length; i++) {
    const opening = /^( {0,3})(`{3,}|~{3,})([^`\n]*)$/.exec(lines[i]);
    if (!opening) continue;
    const end = new RegExp(`^ {0,3}${opening[2][0]}{${opening[2].length},}[ \t]*$`);
    const from = i++;
    while (i < lines.length && !end.test(lines[i])) i++;
    if (opening[1] || opening[2] !== '```' || opening[3].trim() !== 'chat-ui' || i !== from+2) continue;
    let block;try {block = readBlock(lines[from+1]);} catch {continue;}
    if (!block.poster) continue;
    const image = next(i+1), caption = /^> !\[([^\]]+)\]\(([^)]+)\)$/.exec(lines[image+1] || '');
    if (!title(image, CARD_TITLES) || !caption || !CARD_TITLES.has(caption[1]) || caption[2] !== block.poster || /^>/.test(lines[image+2] || '')) continue;
    out.set(image, {end:image+1, poster:block.poster});
    const words = next(image+2);
    if (!title(words, TEXT_TITLES)) continue;
    let last = words;
    while (/^>(?: |$)/.test(lines[last+1] || '')) last++;
    if (last > words) out.set(words, {end:last, poster:block.poster});
  }
  return out;
}
const filePath = (note, local) => note.slice(0, note.lastIndexOf('/')+1) + local;
const mime = ext => ({png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml', avif:'image/avif'}[ext]);
async function loadImages(model, note, vault) {
  const images = Object.create(null);let budget = MAX_IMAGE;
  for (const [key, path] of Object.entries(model.images || {}).slice(0, 100)) {
    if (typeof path !== 'string' || !ASSET.test(path)) continue;
    const file = vault.getAbstractFileByPath(filePath(note, path));
    if (!(file instanceof TFile) || file.stat.size > budget) continue;
    try {
      const bytes = new Uint8Array(await vault.readBinary(file));
      if (bytes.length > budget) continue;
      budget -= bytes.length;
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset+0x8000));
      images[key] = `data:${mime(file.extension.toLowerCase())};base64,${btoa(binary)}`;
    } catch { /* Missing assets do not stop a card from running. */ }
  }
  return images;
}
class Card extends MarkdownRenderChild {
  constructor(el, plugin, note, block) {super(el);Object.assign(this, {plugin, note, block});}
  onload() {this.active = true;this.show().catch(() => this.fail());}
  onunload() {this.active = false;this.dispose();}
  dispose() {this.themeObserver?.disconnect();if (this.cssRef) {this.plugin.app.workspace?.offref?.(this.cssRef);this.cssRef = null;}this.win?.clearTimeout(this.timer);this.win?.removeEventListener('message', this.receive);if (this.group?.delete(this) && !this.group.size) this.group.drop();this.frame?.remove();}
  fail() {
    if (!this.active) return;
    this.dispose();
    this.fallback();
  }
  fallback() {
    if (!this.active) return;
    if (this.frame) {this.frame.style.visibility = 'hidden';this.frame.style.height = '1px';}
    if (this.poster) this.poster.hidden = false;
    if (this.message) {this.message.hidden = !!this.poster;this.message.textContent = 'Chat UI unavailable / 无法加载交互卡片';}
  }
  async show() {
    const el = this.containerEl, {vault} = this.plugin.app, doc = el.ownerDocument, win = this.win = doc.defaultView;
    const wrapper = doc.createElement('div');wrapper.className = 'chat-ui-embed';el.append(wrapper);
    const message = this.message = doc.createElement('div');message.className = 'chat-ui-message';message.textContent = 'Loading Chat UI…';wrapper.append(message);
    if (this.block.poster) {
      const file = vault.getAbstractFileByPath(filePath(this.note, this.block.poster));
      if (file instanceof TFile) {const poster = this.poster = doc.createElement('img');poster.alt = 'Chat UI preview';poster.className = 'chat-ui-poster';poster.hidden = true;poster.src = vault.getResourcePath(file);wrapper.append(poster);}
    }
    const path = filePath(this.note, this.block.source), file = vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.stat.size > MAX_MODEL) return this.fail();
    const raw = await vault.cachedRead(file);
    if (!this.active) return;
    if (raw.length > MAX_MODEL) return this.fail();
    const model = JSON.parse(raw);
    if (model?.format !== 'chat-ui-v1' || typeof model.dil?.code !== 'string' || !model.dil.code) return this.fail();
    const images = await loadImages(model, this.note, vault);
    if (!this.active) return;
    const papers = this.plugin.papers, exported = vault.getAbstractFileByPath(this.note);
    if (papers.sidecar(exported) && !papers.states.has(this.note)) await papers.run(exported);
    if (!this.active) return;
    const notePath = exported?.path || this.note;
    const targets = papers.states.get(notePath)?.targets;
    const group = this.group = this.plugin.group(el, path), frame = this.frame = doc.createElement('iframe');
    frame.title = 'Chat Intelligent UI';frame.setAttribute('sandbox', 'allow-scripts');frame.style.height = '1px';frame.style.visibility = 'hidden';
    const nonce = Array.from(win.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    let ready = false, sent = false;
    const startTimer = () => {win.clearTimeout(this.timer);this.timer = win.setTimeout(() => this.fallback(), 8000);};
    const sync = (key, value) => frame.contentWindow?.postMessage({type:'dil:set', key, value}, '*');
    this.sync = sync;
    const readTheme = () => {
      const dark = doc.body.classList.contains('theme-dark');
      const hostStyle = win.getComputedStyle(wrapper);
      const probe = doc.createElement('span');
      probe.style.display = 'none';
      wrapper.append(probe);
      const resolveVar = (...names) => {
        for (const name of names) {
          if (!hostStyle.getPropertyValue(name).trim()) continue;
          probe.style.color = '';
          probe.style.color = `var(${name})`;
          const computed = win.getComputedStyle(probe).color;
          if (computed) return computed;
        }
        return '';
      };
      let inheritedBg = '';
      for (let node = wrapper; node; node = node.parentElement) {
        const bg = win.getComputedStyle(node).backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {inheritedBg = bg;break;}
      }
      try {
        return {
          dark,
          vars: {
            '--obs-bg': resolveVar('--background-primary') || inheritedBg || (dark ? '#1e1e1e' : '#ffffff'),
            '--obs-bg-alt': resolveVar('--background-primary-alt', '--background-secondary') || (dark ? '#242424' : '#f9f9f9'),
            '--obs-bg-secondary': resolveVar('--background-secondary', '--background-primary-alt') || (dark ? '#262626' : '#f3f3f3'),
            '--obs-bg-code': resolveVar('--code-background', '--background-primary-alt', '--background-secondary') || (dark ? '#262626' : '#f3f3f3'),
            '--obs-border': resolveVar('--background-modifier-border', '--divider-color') || (dark ? '#363636' : 'rgba(13,13,13,.1)'),
            '--obs-text': resolveVar('--text-normal') || (dark ? '#dadada' : '#0d0d0d'),
            '--obs-text-muted': resolveVar('--text-muted') || (dark ? '#b3b3b3' : '#5d5d5d'),
            '--obs-text-faint': resolveVar('--text-faint') || (dark ? '#888888' : '#8f8f8f'),
            '--obs-accent': resolveVar('--text-accent', '--interactive-accent') || (dark ? '#8ab4f8' : '#2964aa'),
            '--obs-accent-bg': resolveVar('--interactive-accent') || (dark ? '#8ab4f8' : '#0d0d0d'),
            '--obs-on-accent': resolveVar('--text-on-accent') || (dark ? '#1e1e1e' : '#ffffff'),
            '--obs-control-bg': resolveVar('--background-modifier-form-field', '--background-secondary') || (dark ? '#262626' : '#ffffff'),
          }
        };
      } finally {probe.remove();}
    };
    const setTheme = () => {
      const theme = readTheme();
      frame.style.colorScheme = theme.dark ? 'dark' : 'light';
      frame.contentWindow?.postMessage({type:'dil:theme', dark:theme.dark, vars:theme.vars}, '*');
    };
    this.themeObserver = new win.MutationObserver(setTheme);
    this.themeObserver.observe(doc.body,{attributes:true,attributeFilter:['class','style']});
    this.cssRef = this.plugin.app.workspace?.on?.('css-change', setTheme) || null;

    this.receive = e => {
      if (e.source !== frame.contentWindow || e.origin !== 'null') return;
      const d = e.data;
      if (d?.type === 'dil:hello') {
        // Obsidian can detach and reattach a note section as it scrolls. The iframe then
        // starts a new document, even if the MarkdownRenderChild is still the same.
        sent = true;ready = false;startTimer();setTheme();
        frame.contentWindow.postMessage({type:'dil:init', card:this.block.card, dil:model.dil, images, text:model.text, citationFiles:[...targets?.keys() || []]}, '*');
        for (const [key, value] of group.state) sync(key, value);
      } else if (d?.type === 'dil:ready' && sent) ready = true;
      else if (d?.type === 'dil:size' && ready && typeof d.height === 'number' && Number.isFinite(d.height) && d.height > 0) {
        win.clearTimeout(this.timer);message.hidden = true;if (this.poster) this.poster.hidden = true;
        frame.style.height = `${Math.min(2400, Math.ceil(d.height))}px`;frame.style.visibility = '';
      } else if (d?.type === 'dil:file-citation' && ready && targets?.has(d.file)) {
        void papers.openCitation(targets.get(d.file),notePath).catch(console.error);
      } else if (d?.type === 'dil:error') this.fail();
      else if (d?.type === 'dil:state' && ready && typeof d.key === 'string' && d.key.length <= 256 && (group.state.has(d.key) || group.state.size < 256)) {
        let value;try {const json = JSON.stringify(d.value);if (json?.length > 64000) return;value = JSON.parse(json);} catch {return;}
        group.state.set(d.key, value);
        for (const card of group) if (card !== this) card.sync(d.key, value);
      }
    };
    group.add(this);win.addEventListener('message', this.receive);
    startTimer();
    frame.srcdoc = frameDoc(nonce);wrapper.append(frame);
  }
}
module.exports = class ChatIntelligentUI extends Plugin {
  onload() {
    this.groups = new WeakMap();
    this.papers = new PaperLinks(this);
    this.papers.start();
    let lastText, sections;
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (!(el.matches('.callout[data-callout="note"]') || (el.children.length === 1 && el.firstElementChild?.matches('.callout[data-callout="note"]')))) return;
      const info = ctx.getSectionInfo(el);
      if (!info?.text) return;
      if (info.text !== lastText) {lastText = info.text;sections = backupSections(lastText);}
      const range = sections.get(info.lineStart);
      if (!range || (info.lineEnd !== range.end && info.lineEnd !== range.end+1)) return;
      // Do not hide the Markdown backup when the inline fallback file is missing.
      if (this.app.vault.getAbstractFileByPath(filePath(ctx.sourcePath, range.poster)) instanceof TFile) el.classList.add('chat-ui-export-backup');
    });
    this.registerMarkdownCodeBlockProcessor('chat-ui', (source, el, ctx) => {
      try {ctx.addChild(new Card(el, this, ctx.sourcePath, readBlock(source)));}
      catch {el.textContent = 'Invalid chat-ui block / 无效的交互卡片配置';}
    });
  }
  onunload() {this.papers.stop();}
  group(el, path) {
    const view = el.closest('.markdown-preview-view, .markdown-source-view') || el.ownerDocument;
    let groups = this.groups.get(view);
    if (!groups) {groups = new Map();this.groups.set(view, groups);}
    if (!groups.has(path)) {const group = new Set();group.state = new Map();group.drop = () => groups.delete(path);groups.set(path, group);}
    return groups.get(path);
  }
};
