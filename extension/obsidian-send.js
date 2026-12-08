// Send to Obsidian (prototype). obsidian.html is a tab the panel opens: it receives the
// Markdown and every file of the ZIP export from the ChatGPT tab over a port, then writes them
// into the vault folder the user authorized once (File System Access API), in the same layout
// as the ZIP: <folder>/<title>/<title>.md beside assets/, ui/ and files/, so no link changes.
// Images are read on chatgpt.com while the user is signed in; nothing goes over the network
// here and no Obsidian plugin is needed. The panel loads this file too, for the sending side.
(function(root) {
  'use strict';
  const I18n = root.ChatExportI18n || (typeof module !== 'undefined' ? require('./i18n.js') : null), t = (...a) => I18n.t(...a);
  // Raw bytes per port message; base64 makes it about a third larger, well below Chrome's
  // 64 MB message limit.
  const CHUNK = 4 * 1024 * 1024;
  const DB = 'chat-export-obsidian', STORE = 'kv', EXPORT_FOLDER = 'ChatGPT \u5bf9\u8bdd';

  // One file or folder name that Windows and Chrome both accept. Chrome's check (File System
  // Access, like net::IsSafePortablePathComponent) refuses with "Name is not allowed": control and
  // format characters (the invisible zero-width joiner in Malayalam, Arabic or emoji titles), `~`,
  // a trailing dot or space, device names and the .lnk / .local endings. Only the file and folder
  // names change; the title inside the note stays as ChatGPT wrote it. At most 90 characters, the
  // panel's file name rule, counted so an emoji is never cut in half.
  function safeSegment(name, fallback = '_') {
    let s = String(name ?? '').replace(/[\p{Cc}\p{Cf}\p{Cs}]|[\uFDD0-\uFDEF\uFFFE\uFFFF]/gu, '').replace(/~/g, '～').replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, ' ').trim();
    s = Array.from(s).slice(0, 90).join('').replace(/[ .]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = `_${s}`;
    if (/\.(lnk|local)$/i.test(s)) s += '_';
    return s && s !== '.' && s !== '..' ? s : fallback;
  }
  // If Chrome still refuses a name: letters, digits, marks and plain punctuation only.
  const plainSegment = (name, fallback) => safeSegment(Array.from(String(name ?? '')).map(c => /[\p{L}\p{M}\p{N} _\-.,()（），。、·]/u.test(c) ? c : '_').join('').replace(/_+/g, '_'), fallback);
  // A relative path ("Inbox/ChatGPT", "assets/x.png"): split on either slash, empty, "." and
  // ".." parts dropped so nothing lands outside the chosen folder.
  function safePath(path) {
    return String(path ?? '').replace(/\\/g, '/').split('/').map(p => p.trim()).filter(p => p && p !== '.' && p !== '..').map(p => safeSegment(p));
  }
  // "名字", "名字 2", "名字 3"…: the first that taken() says is free.
  async function uniqueName(base, taken) {
    for (let n = 1; n < 1000; n++) {const name = n === 1 ? base : `${base} ${n}`;if (!(await taken(name))) return name;}
    throw Error(t('obs.tooMany'));
  }
  function toBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }
  const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  // Opens the note in Obsidian. The chosen folder can be anywhere in the vault, and the page cannot
  // see the path above it, so the note is opened by its name in the vault Obsidian has open
  // (Obsidian finds a bare name as it finds a link). When the folder is the vault itself, its
  // name and the full path are known and given.
  const obsidianUrl = (note, vault, path) => vault
    ? `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(path)}`
    : `obsidian://open?file=${encodeURIComponent(note)}`;

  // Sending side (panel, chatgpt.com): the note, a list of files, then each file in chunks.
  async function sendJob(port, job) {
    const files = job.files.filter(f => f.blob);
    port.postMessage({type: 'meta', meta: job.meta, md: job.md, files: files.map(f => ({path: f.path, type: f.blob.type, size: f.blob.size}))});
    for (let index = 0; index < files.length; index++) {
      const blob = files[index].blob;
      for (let offset = 0; offset < blob.size; offset += CHUNK)
        port.postMessage({type: 'chunk', index, data: toBase64(new Uint8Array(await blob.slice(offset, offset + CHUNK).arrayBuffer()))});
    }
    port.postMessage({type: 'end'});
  }
  // Receiving side: collects the messages above; returns the job once 'end' arrives and every
  // file has the size the sender announced.
  function receiver() {
    let head = null;const parts = [];
    return message => {
      if (message?.type === 'meta') {head = message;head.files.forEach((_, i) => parts[i] = []);return null;}
      if (!head) throw Error(t('obs.noMeta'));
      if (message.type === 'chunk') {parts[message.index].push(fromBase64(message.data));return null;}
      if (message.type !== 'end') return null;
      const files = head.files.map((f, i) => ({path: f.path, blob: new Blob(parts[i], {type: f.type})}));
      const short = files.find((f, i) => f.blob.size !== head.files[i].size);
      if (short) throw Error(t('obs.short', short.path));
      return {meta: head.meta, md: head.md, files};
    };
  }

  // Writes the note and its files under <folder>/<title>/. Returns the note's path inside the
  // chosen folder.
  async function writeJob(vault, folder, job, log = () => {}) {
    let dir = vault;
    for (const part of safePath(folder)) dir = await dir.getDirectoryHandle(part, {create: true});
    const exists = async name => {
      try {await dir.getDirectoryHandle(name);return true;}
      catch (e) {if (e?.name === 'TypeMismatchError') return true;if (e?.name === 'NotFoundError') return false;throw e;}
    };
    // The title as the folder's name; if Chrome refuses it anyway (a TypeError), a plainer one.
    const bases = [safeSegment(job.meta?.title, 'ChatGPT'), plainSegment(job.meta?.title, 'ChatGPT')];let name, home;
    for (let i = 0; i < bases.length; i++) {
      try {
        name = await uniqueName(bases[i], exists);
        home = await dir.getDirectoryHandle(name, {create: true});
        break;
      } catch (e) {
        if (e?.name !== 'TypeError' || i === bases.length - 1) throw e;
        log(t('obs.badName', bases[i]));
      }
    }
    const write = async (parent, file, blob) => {const writable = await (await parent.getFileHandle(file, {create: true})).createWritable();await writable.write(blob);await writable.close();};
    let bytes = job.md.length;const renamed = [];
    for (const f of job.files) {
      const parts = safePath(f.path);
      if (!parts.length) continue;
      if (parts.join('/') !== f.path) renamed.push(`${f.path} → ${parts.join('/')}`);
      let parent = home;
      for (const part of parts.slice(0, -1)) parent = await parent.getDirectoryHandle(part, {create: true});
      await write(parent, parts.at(-1), f.blob);bytes += f.blob.size;log(t('obs.wrote', parts.join('/'), (f.blob.size / 1024).toFixed(0)));
    }
    await write(home, `${name}.md`, new Blob([job.md], {type: 'text/markdown'}));
    return {name, notePath: [...safePath(folder), name, `${name}.md`].join('/'), files: job.files.length, bytes, renamed};
  }

  // Where an answer about a paper goes: directly into Paper Workbench's note for that paper under
  // wiki/papers/ (creating the Paper Workbench note if it only exists in zotero-doc.json, or
  // replacing its generated body while keeping its YAML properties and user handwritten sections).
  // Card JSON and image assets are isolated under <paperFolder>/chat-ui/<paperKey>/ so sibling
  // paper notes in the same folder never overwrite one another. With no unique paper match, the
  // export falls back to ChatGPT 对话/<title>/<title>.md.
  const PAPERS = ['wiki', 'papers'];
  const ZOTERO_MANIFEST = ['sources', 'literature', 'manifests', 'zotero-doc.json'];
  const PROTECTED_HEADINGS = new Set(['\u4eba\u5de5\u590d\u6838', 'Human Review', '\u63d0\u95ee', '\u6211\u7684\u7406\u89e3', '\u6bb5\u843d\u6279\u6ce8']);
  const MY_UNDERSTANDING = '\u6211\u7684\u7406\u89e3';
  const pdfKey = name => /\(([A-Z0-9]{8})\)\.pdf$/i.exec(name)?.[1].toUpperCase();
  const pdfName = value => String(value ?? '').replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0].trim().split('/').pop().normalize('NFC');
  const normText = value => String(value ?? '').replace(/<[^>]+>/g, '').normalize('NFKC').toLowerCase().replace(/[\s\u00a0]+/g, ' ').trim();
  const stripHtml = value => String(value ?? '').replace(/<[^>]+>/g, '').trim();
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
  function frontmatter(text) {
    const {fmBlock} = splitFrontmatter(text);
    const fm = {};
    if (!fmBlock) return fm;
    for (const line of fmBlock.split(/\r?\n/)) {
      const m = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
      if (m) {
        const raw = m[2].trim();
        fm[m[1]] = raw === 'null' || raw === '~' ? '' : raw.replace(/^(['"])(.*)\1$/, '$2');
      }
    }
    return fm;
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
  async function rewriteExportFiles(files, prefix) {
    const cleanPrefix = String(prefix || '').replace(/^\/+|\/+$/g, '');
    const out = [];
    for (const f of files || []) {
      const parts = safePath(f.path);
      if (!parts.length) continue;
      const rel = parts.join('/');
      let blob = f.blob;
      if (cleanPrefix && /^ui\/chat-ui-[\w-]+\.json$/.test(rel) && blob) {
        try {
          const model = JSON.parse(await blob.text());
          if (model?.images && typeof model.images === 'object') {
            for (const [k, v] of Object.entries(model.images)) {
              if (typeof v === 'string' && /^(?:assets|files)\//.test(v)) model.images[k] = `${cleanPrefix}/${v}`;
            }
            blob = new Blob([JSON.stringify(model)], {type: 'application/json'});
          }
        } catch {}
      }
      out.push({path: cleanPrefix ? `${cleanPrefix}/${rel}` : rel, origPath: f.path, blob});
    }
    // Write citations.json last so Obsidian sees all card JSONs and assets already on disk.
    out.sort((a, b) => (a.origPath === 'ui/citations.json' ? 1 : 0) - (b.origPath === 'ui/citations.json' ? 1 : 0));
    return out;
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
  async function paperNotes(vault) {
    let dir = vault;
    try {for (const part of PAPERS) dir = await dir.getDirectoryHandle(part);} catch {return [];}
    const notes = [];
    async function walk(handle, path, depth) {
      for await (const [name, entry] of handle.entries()) {
        if (name.startsWith('.') || name === 'images' || name === 'close-reading' || name === 'chat-ui' || name === 'assets' || name === 'ui') continue;
        if (entry.kind === 'directory') {if (depth < 4) await walk(entry, [...path, name], depth + 1);continue;}
        if (!/\.md$/i.test(name)) continue;
        const file = await entry.getFile();
        const fm = frontmatter(await file.slice(0, 16384).text());
        if (fm.type === 'paper' || fm.source_pdf || fm.zotero_attachment) {
          notes.push({folder: path.join('/'), name, path: [...path, name].join('/'), fm});
        }
      }
    }
    await walk(dir, PAPERS, 0);
    return notes;
  }
  async function zoteroItems(vault) {
    try {
      let dir = vault;
      for (const part of ZOTERO_MANIFEST.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      const file = await (await dir.getFileHandle(ZOTERO_MANIFEST.at(-1))).getFile();
      const data = JSON.parse(await file.text());
      return Array.isArray(data?.items) ? data.items.filter(i => i && i.active === true && i.attachment_key) : [];
    } catch {return [];}
  }
  function buildPaperCandidates(notes, items, now = new Date()) {
    const byAtt = new Map(), byPdf = new Map(), bySha = new Map(), candidates = [];
    for (const item of items) {
      const att = String(item.attachment_key || '').toUpperCase();
      if (att) byAtt.set(att, item);
      if (item.destination) byPdf.set(pdfName(item.destination), item);
      if (item.sha256) bySha.set(String(item.sha256).toLowerCase(), item);
    }
    const usedItems = new Set();
    for (const note of notes) {
      const att = String(note.fm.zotero_attachment || '').toUpperCase();
      const spdf = note.fm.source_pdf ? pdfName(note.fm.source_pdf) : '';
      const sha = String(note.fm.source_sha256 || '').toLowerCase();
      const zotero = (att && byAtt.get(att)) || (spdf && byPdf.get(spdf)) || (sha && bySha.get(sha)) || null;
      if (zotero) usedItems.add(zotero);
      const paperKey = safeSegment(note.fm.chat_ui_key || att || zotero?.attachment_key || shortKey(note.path), shortKey(note.path));
      const baseName = note.name.replace(/\.md$/i, '');
      candidates.push({
        existingPath: note.path,
        notePath: note.path,
        folder: note.folder,
        fileName: note.name,
        name: baseName,
        displayTitle: note.fm.display_title || baseName,
        paperKey,
        assetPrefix: `chat-ui/${paperKey}`,
        fm: note.fm,
        zotero
      });
    }
    const today = localDate(now);
    for (const item of items) {
      if (usedItems.has(item)) continue;
      const col = safePath(item.collection_path || '');
      const folder = [...PAPERS, ...col].join('/');
      const firstAuthor = (Array.isArray(item.creators) && item.creators[0] ? String(item.creators[0]).trim() : '') || 'Unknown author';
      const title = stripHtml(item.title || pdfName(item.destination || item.source_filename || '').replace(/\.pdf$/i, '')) || 'Untitled';
      const displayTitle = `${today} - ${firstAuthor} - ${title}`;
      const baseName = pwFileName(displayTitle, 220);
      const fileName = `${baseName}.md`;
      const paperKey = safeSegment(item.attachment_key || shortKey(`${folder}/${fileName}`), shortKey(fileName));
      candidates.push({
        existingPath: null,
        notePath: `${folder}/${fileName}`,
        folder,
        fileName,
        name: baseName,
        displayTitle,
        paperKey,
        assetPrefix: `chat-ui/${paperKey}`,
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
  function matchCandidateByPdf(cand, name, key) {
    const att = String(cand.fm?.zotero_attachment || cand.zotero?.attachment_key || '').toUpperCase();
    const pdfNames = new Set([
      cand.fm?.source_pdf ? pdfName(cand.fm.source_pdf) : '',
      cand.zotero?.destination ? pdfName(cand.zotero.destination) : '',
      cand.zotero?.destination_name ? pdfName(cand.zotero.destination_name) : '',
      cand.zotero?.source_filename ? pdfName(cand.zotero.source_filename) : ''
    ].filter(Boolean));
    const keys = new Set([att, ...[...pdfNames].map(pdfKey)].filter(Boolean));
    return (key && keys.has(key)) || pdfNames.has(name);
  }
  function matchCandidatesByAuthorYear(candidates, haystack) {
    const found = new Set();
    for (const cand of candidates) {
      const year = String(cand.fm?.year || cand.zotero?.year || '').trim();
      const firstCreator = Array.isArray(cand.zotero?.creators) && cand.zotero.creators[0]
        ? String(cand.zotero.creators[0]).trim()
        : (cand.displayTitle?.split(' - ')[1] || '').trim();
      const last = firstCreator.split(/\s+/).at(-1)?.toLowerCase() || '';
      if (!year || !/^\d{4}$/.test(year) || last.length < 3) continue;
      if (!new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(haystack) || !haystack.includes(year)) continue;
      const journal = normText(cand.fm?.journal || cand.zotero?.journal || '');
      const titleWords = normText(cand.fm?.title || cand.zotero?.title || '').split(/[^a-z0-9]+/).filter(w => w.length >= 6);
      const wordHits = titleWords.filter(w => haystack.includes(w)).length;
      if ((journal.length >= 5 && haystack.includes(journal)) || wordHits >= 2) found.add(cand);
    }
    return found;
  }
  async function resolvePaperTarget(vault, citations, job) {
    const list = Array.isArray(citations) ? citations.filter(c => typeof c?.file === 'string' && /\.pdf$/i.test(c.file)) : [];
    const groups = [list.filter(c => !c.context), list.filter(c => c.context)].map(g => new Set(g.map(c => pdfName(c.file))));
    const haystack = normText((job?.meta?.title || '') + '\n' + (job?.md || ''));
    if (!groups.some(g => g.size) && !haystack) return null;
    const [notes, items] = await Promise.all([paperNotes(vault), zoteroItems(vault)]);
    const candidates = buildPaperCandidates(notes, items);
    if (!candidates.length) return null;
    for (const names of groups) {
      if (!names.size) continue;
      const found = new Set();
      for (const name of names) {
        const key = pdfKey(name);
        for (const cand of candidates) if (matchCandidateByPdf(cand, name, key)) found.add(cand);
      }
      if (found.size === 1) return [...found][0];
      if (found.size > 1) return null;
    }
    if (haystack) {
      const byDoi = new Set();
      for (const cand of candidates) {
        const doi = String(cand.fm?.doi || cand.zotero?.doi || '').trim().toLowerCase();
        if (/^10\.\d{4,9}\/\S+/.test(doi) && haystack.includes(doi)) byDoi.add(cand);
      }
      if (byDoi.size === 1) return [...byDoi][0];
      if (byDoi.size > 1) return null;
      const byTitle = new Set();
      for (const cand of candidates) {
        const title = normText(cand.fm?.title || cand.zotero?.title || '');
        if (title.length >= 15 && haystack.includes(title)) byTitle.add(cand);
      }
      if (byTitle.size === 1) return [...byTitle][0];
      if (byTitle.size > 1) return null;
      const byAuthorYear = matchCandidatesByAuthorYear(candidates, haystack);
      if (byAuthorYear.size === 1) return [...byAuthorYear][0];
    }
    return null;
  }
  async function paperFolder(vault, citations, job) {
    const resolved = await resolvePaperTarget(vault, citations, job);
    return resolved ? resolved.folder : null;
  }
  async function writePaperJob(vault, target, job, log = () => {}) {
    let dir = vault;
    for (const part of safePath(target.folder)) dir = await dir.getDirectoryHandle(part, {create: true});
    let existingText = '';
    try {
      const existingFile = await (await dir.getFileHandle(target.fileName)).getFile();
      existingText = await existingFile.text();
    } catch {}
    const mergedMd = mergePaperNote({existingText, exportMd: job.md, target, meta: job.meta});
    const rewrittenFiles = await rewriteExportFiles(job.files, target.assetPrefix);
    const write = async (parent, file, blob) => {const writable = await (await parent.getFileHandle(file, {create: true})).createWritable();await writable.write(blob);await writable.close();};
    const writeOne = async f => {
      const parts = safePath(f.path);
      if (!parts.length) return;
      let parent = dir;
      for (const part of parts.slice(0, -1)) parent = await parent.getDirectoryHandle(part, {create: true});
      await write(parent, parts.at(-1), f.blob);
      bytes += f.blob.size;
      log(t('obs.wrote', parts.join('/'), (f.blob.size / 1024).toFixed(0)));
    };
    let bytes = mergedMd.length;const renamed = [];
    const sidecars = rewrittenFiles.filter(f => f.origPath === 'ui/citations.json');
    const assets = rewrittenFiles.filter(f => f.origPath !== 'ui/citations.json');
    // Write card JSONs & assets first, then the paper note itself, then citations.json last so
    // Obsidian's create/modify handler reads the updated note and all assets already on disk.
    for (const f of assets) await writeOne(f);
    await write(dir, target.fileName, new Blob([mergedMd], {type: 'text/markdown'}));
    for (const f of sidecars) await writeOne(f);
    return {name: target.name, notePath: target.notePath, files: rewrittenFiles.length, bytes, renamed, replaced: Boolean(existingText), paperNote: true};
  }
  const jobCitations = async job => {
    const file = job?.files?.find(f => f.path === 'ui/citations.json');
    try {return file ? JSON.parse(await file.blob.text()) : [];} catch {return [];}
  };

  // The chosen folder's handle lives in this extension's IndexedDB; handles cannot go into
  // chrome.storage. (The key is still 'vault' so a folder picked in 0.11.8–0.11.10 is kept.)
  function db(mode, use) {
    return new Promise((ok, fail) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {const tx = open.result.transaction(STORE, mode), request = use(tx.objectStore(STORE));
        tx.oncomplete = () => {open.result.close();ok(request.result);};tx.onerror = () => fail(tx.error);};
    });
  }
  const loadVault = () => db('readonly', s => s.get('vault'));
  const saveVault = handle => db('readwrite', s => s.put(handle, 'vault'));
  const isVault = async handle => {try {await handle.getDirectoryHandle('.obsidian');return true;} catch {return false;}};

  // The relay tab opens in the background. It comes to the front only when it needs a click: the
  // first time (choose a folder) and when Chrome asks again to allow writing. Otherwise it writes,
  // tells the ChatGPT tab (which opens the note in Obsidian) and closes itself.
  // The folder's name goes into the shared settings (obsidianFolder), which the toolbar panel, the
  // settings tab and the sidebar show under Obsidian → 笔记文件夹.
  // Not from an incognito window: the settings are one with the normal windows, whose own folder
  // (another one, or none) would then be shown under this name, and the name would stay after the
  // incognito windows are closed.
  const remember = name => {try {if (chrome.extension?.inIncognitoContext) return;chrome.storage?.local?.get('obsidianFolder', v => {if (v?.obsidianFolder !== name) chrome.storage.local.set({obsidianFolder: name});});} catch {}};
  function boot(doc) {
    const $ = id => doc.getElementById(id), win = doc.defaultView, started = performance.now();
    // The shared look (ui-kit.js). Extension pages run no inline scripts, so it is added here.
    const UI = root.ChatExportUI;
    if (UI) {doc.head.insertAdjacentHTML('beforeend', `<style>${UI.css}</style>`);doc.querySelector('.logo').innerHTML = UI.icon('gem');}
    I18n.fill(doc);doc.title = t('obs.title');
    const scheme = win.matchMedia?.('(prefers-color-scheme: dark)'), theme = () => doc.body.classList.toggle('dark', !!scheme?.matches);
    theme();scheme?.addEventListener?.('change', theme);
    const say = (text, warn = false) => {$('status').textContent = text;$('status').className = warn ? 'warn' : '';};
    const log = text => {$('log').textContent += `${((performance.now() - started) / 1000).toFixed(2)}s  ${text}\n`;};
    const show = (...ids) => ['pick', 'grant', 'write', 'open', 'repick'].forEach(id => $(id).hidden = !ids.includes(id));
    // A second line under the status: what to do, with the words to look for in bold.
    const hint = html => {$('hint').hidden = !html;$('hint').innerHTML = html || '';};
    // Where the note goes: the chosen folder (the page cannot see the path above it), then the
    // note's own folder, in a grey box (a path); words that are not a path go without it.
    // A saved note's path opens the note in Obsidian; a folder cannot be opened from the browser.
    const dest = (text, path = true, url = '') => {const d = $('dest');d.textContent = text;d.classList.toggle('chip', path);d.classList.toggle('link', !!url);
      d.title = url ? t('obs.openNote') : '';d.onclick = url ? () => {win.location.href = url;} : null;};
    const front = async () => {try {const tab = await chrome.tabs.getCurrent();if (tab) await chrome.tabs.update(tab.id, {active: true});} catch {}};
    try {$('version').textContent = `v${chrome.runtime.getManifest().version}`;} catch {}
    const params = new URLSearchParams(win.location.search), tabId = Number(params.get('tab')), jobId = params.get('job');
    // ?setup: opened from the panel's 更改笔记文件夹 to see or change the folder; nothing is sent.
    const setup = params.has('setup');let changed = false;
    if (!setup && (!tabId || !jobId)) {say(t('obs.alone'), true);return;}

    let job = null, folder = null, port = null, done = false, writing = false, target = null;
    // Before writing: the note's path as it will be (a second copy gets 「 2」); after: as written.
    // A folder alone ends in 「 /」 so it too reads as a path.
    const notePath = () => {
      if (target?.notePath) return ' / ' + target.notePath.split('/').join(' / ');
      const name = safeSegment(job?.meta?.title, 'ChatGPT'), where = EXPORT_FOLDER.split('/').join(' / ');
      return job ? ' / '+where+' / '+name+' / '+name+'.md' : ' / '+where+' /';
    };
    async function refresh() {
      folder = await loadVault().catch(() => null);
      if (!folder) {
        dest(t('obs.noFolder'), false);show('pick');
        if (setup || job) {
          say(setup ? t('obs.setupNone') : t('obs.firstUse',EXPORT_FOLDER));
          hint(setup ? t('obs.setupHint',EXPORT_FOLDER) : t('obs.firstHint',EXPORT_FOLDER));
          if (!setup) front();
        } else say(t('obs.receiving'));
        return;
      }
      const perm = await folder.queryPermission({mode: 'readwrite'});
      if (perm === 'granted' && !(await isVault(folder))) {
        dest(folder.name);show('repick');say(t('obs.firstUse',EXPORT_FOLDER),true);hint(t('obs.setupHint',EXPORT_FOLDER));front();return;
      }
      if (perm === 'granted' && job && !target) {
        target = await resolvePaperTarget(folder, await jobCitations(job), job).catch(e => {log(String(e?.message || e));return null;});
        if (target) log(t('obs.paperFolder', target.notePath));
      }
      dest(folder.name+notePath());remember(folder.name);
      log(t('obs.permState', perm));
      if (setup) {show('repick');hint('');say(changed ? t('obs.setupDone', folder.name) : t('obs.setupNow', folder.name));return;}
      if (!job) return;
      if (perm === 'granted') return write();
      // Chrome forgets the permission when this kind of tab closes, unless the user picks
      // 每次访问时都允许 in its prompt; say so, or it asks again for every chat.
      show('grant', 'repick');front();
      say(t('obs.needGrant', folder.name));
      hint(t('obs.grantHint'));
    }
    async function write() {
      if (done || writing) return;
      writing = true;
      show();hint('');say(t('obs.writing'));
      try {
        if (!(await isVault(folder))) {await refresh();return;}
        const started2 = performance.now();
        if (!target) target = await resolvePaperTarget(folder, await jobCitations(job), job).catch(() => null);
        const writeExport = () => target ? writePaperJob(folder, target, job, log) : writeJob(folder, EXPORT_FOLDER, job, log);
        const result = win.navigator.locks ? await win.navigator.locks.request('obsidian-export-write',writeExport) : await writeExport();
        done = true;
        const url = obsidianUrl(result.name, folder.name, result.notePath);
        const warn = result.renamed.length > 0;dest(`${folder.name} / ${result.notePath.split('/').join(' / ')}`, true, url);
        say(t('obs.saved', result.files + 1, (result.bytes / 1048576).toFixed(1), ((performance.now() - started2) / 1000).toFixed(2)) + (warn ? `\n${t('obs.renamed', result.renamed.length)}\n${result.renamed.join('\n')}` : ''), warn);
        log(t('obs.done', url));
        $('open').onclick = () => {win.location.href = url;};show('open', 'repick');
        // The ChatGPT tab opens the note; this tab closes unless there is something to read here or
        // nobody is left to open it.
        if (port) {
          port.postMessage({type: 'written', path: `${folder.name}/${result.notePath}`, url});
          if (!warn) setTimeout(() => win.close(), 300);
        } else win.location.href = url;
      } catch (e) {say(t('obs.writeFailed', e?.message || e), true);log(String(e?.stack || e));show('write', 'repick');front();}
      finally {writing = false;}
    }
    async function pick() {
      try {
        const handle = await win.showDirectoryPicker({id: 'chat-export-vault', mode: 'readwrite', startIn: folder || 'documents'});
        if (!(await isVault(handle))) {say(t('obs.firstUse',EXPORT_FOLDER),true);hint(t('obs.setupHint',EXPORT_FOLDER));return;}
        log(t('obs.picked', handle.name));await saveVault(handle);changed = true;await refresh();
      } catch (e) {if (e?.name !== 'AbortError') say(t('obs.pickFailed', e?.message || e), true);}
    }
    $('pick').onclick = pick;$('repick').onclick = pick;$('write').onclick = write;
    $('grant').onclick = async () => {const perm = await folder.requestPermission({mode: 'readwrite'});log(`requestPermission → ${perm}`);perm === 'granted' ? write() : refresh();};

    if (setup) {$('convLab').hidden = true;$('conv').textContent = t('obs.folderLabel');refresh();return;}
    const take = receiver();let received = 0;
    port = chrome.tabs.connect(tabId, {name: `obsidian:${jobId}`, frameId: 0});
    port.onMessage.addListener(message => {
      try {
        if (message.type === 'chunk') received += message.data.length * 3 / 4;
        if (message.type === 'meta') {$('conv').textContent = message.meta?.title || t('obs.untitled');log(t('obs.receiveStart', message.files.length, message.md.length));}
        const finished = take(message);
        if (!finished) {if (message.type === 'chunk') say(t('obs.receivingMb', (received / 1048576).toFixed(1)));return;}
        job = finished;log(t('obs.received', (received / 1048576).toFixed(1)));port.postMessage({type: 'received'});refresh();
      } catch (e) {say(t('obs.receiveFailed', e?.message || e), true);front();}
    });
    port.onDisconnect.addListener(() => {port = null;if (!job) {say(t('obs.disconnected'), true);front();}});
    refresh();
  }

  const api = {CHUNK, frontmatter, paperFolder, resolvePaperTarget, mergePaperNote, rewriteExportMarkdown, writePaperJob, safeSegment, safePath, uniqueName, toBase64, fromBase64, obsidianUrl, sendJob, receiver, writeJob, boot};
  root.ChatExportObsidian = api;
  if (typeof module !== 'undefined') module.exports = api;
  // The page shows the language picked in the settings (read first), or the browser's.
  if (root.document?.getElementById?.('dest') && root.location?.protocol === 'chrome-extension:') {
    const store = root.ChatExportSettings?.open();
    Promise.resolve(store?.ready).catch(() => {}).then(() => {I18n.setLocale(store?.values?.language || 'auto');boot(root.document);});
  }
})(globalThis);
