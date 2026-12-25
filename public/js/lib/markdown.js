// Mise en forme des messages, façon Slack — sans bibliothèque.
//   ```bloc de code```  `code`  *gras* ou **gras**  _italique_  ~barré~  ||caché||  > citation  # titre
//   - liste  1. liste numérotée  - [ ] case à cocher  | tableau |  [texte](https://lien)  liens nus  @mention  #canal  :emoji:
import { esc, icon } from './dom.js';

// Résolution des @mentions, #canaux et :emoji: de l'équipe, fournie par l'application
let resolve = { user: () => null, me: '', channel: () => false, emoji: () => null };
export const setResolver = r => { resolve = r; };

// ---------- Coloration du code ----------
const KEYWORDS = new Set(('abstract and as async await break case catch class const continue def default del do done elif else end enum esac export extends false fi final finally fn for foreach from func function go if impl implements import in instanceof interface is let local match module mut namespace new nil none not null of or package private protected public pub raise return self static struct super switch then this throw throws trait true try type typeof undefined use using var void when where while with yield echo require include').split(' '));
const SQL = new Set('select insert update delete where join left right inner outer on group by order limit offset values into create table drop alter set and or not null as distinct having union all primary key references index begin commit rollback returning from in is like exists case when then else end'.split(' '));
const HASH = /^(py|python|sh|bash|zsh|shell|console|rb|ruby|ya?ml|toml|ini|conf|env|docker(file)?|make(file)?|r|perl|pl|php|nginx|elixir|ex)$/i;
const DASH = /^(sql|psql|mysql|lua|haskell|hs|ada)$/i;
const PLAIN = /^(text|txt|texte|log|plain|csv)$/i;
const strings = '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`';
const cache = new Map();
function lexer(lang) {
  if (cache.has(lang)) return cache.get(lang);
  const com = ['\\/\\*[\\s\\S]*?\\*\\/', '<!--[\\s\\S]*?-->'];
  if (HASH.test(lang)) com.push('(?<![\\w$&])#[^\\n]*'); else if (DASH.test(lang)) com.push('--[^\\n]*');
  else if (!/^(css|json|html|xml)$/i.test(lang)) com.push('(?<!:)\\/\\/[^\\n]*');
  if (/^php$/i.test(lang)) com.push('(?<!:)\\/\\/[^\\n]*');
  const re = new RegExp(`(${com.join('|')})|(${strings})|(\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_$][\\w$]*)(?=\\s*\\()|([A-Za-z_$][\\w$]*)`, 'g');
  cache.set(lang, re);
  return re;
}
export function highlight(code, lang = '') {
  if (PLAIN.test(lang) || code.length > 20000) return esc(code); // très long : sans couleurs, pour rester fluide
  if (/^(diff|patch)$/i.test(lang)) {
    return code.split('\n').map(l => /^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l) ? `<span class="t-${l[0] === '+' ? 'add' : 'del'}">${esc(l)}</span>` : /^@@/.test(l) ? `<span class="t-fn">${esc(l)}</span>` : esc(l)).join('\n');
  }
  const sql = DASH.test(lang);
  const isKw = w => (sql ? SQL.has(w.toLowerCase()) : KEYWORDS.has(w));
  let out = '', last = 0;
  for (const m of code.matchAll(lexer(lang))) {
    out += esc(code.slice(last, m.index));
    const [tok, com, str, num, fn, word] = m;
    const cls = com ? 'com' : str ? 'str' : num ? 'num' : fn ? (isKw(fn) ? 'kw' : 'fn') : isKw(word) ? 'kw' : '';
    out += cls ? `<span class="t-${cls}">${esc(tok)}</span>` : esc(tok);
    last = m.index + tok.length;
  }
  return out + esc(code.slice(last));
}

// opts.tasks : les cases à cocher sont cliquables (notes partagées)
export function renderText(text, opts = {}) {
  const parts = String(text || '').split(/```/);
  let html = '';
  const st = { task: 0, ...opts };
  parts.forEach((part, i) => {
    if (i % 2 === 1 && i < parts.length - 1) {
      const nl = part.indexOf('\n');
      let lang = nl > 0 ? part.slice(0, nl).trim() : '';
      let code = part;
      if (/^[\w+#.-]{1,20}$/.test(lang)) code = part.slice(nl + 1); else lang = '';
      code = code.replace(/^\n/, '').replace(/\n$/, '');
      const long = code.split('\n').length > 24;
      html += `<div class="codeblock${long ? ' long' : ''}"><div class="cb-bar"><span translate="no">${esc(lang || 'code')}</span><button class="cb-copy" type="button" data-act="copy-code">${icon('copy')}<span>Copier</span></button></div><pre><code translate="no">${highlight(code, lang)}</code></pre>${long ? '<button type="button" class="cb-more" data-act="expand-code">Tout afficher</button>' : ''}</div>`;
    } else {
      const raw = i % 2 === 1 ? '```' + part : part; // bloc non fermé : texte brut
      html += renderBlocks(raw.replace(/^\n+|\n+$/g, ''), st);
    }
  });
  return html;
}

// Paragraphes, titres, citations, listes et tableaux
function renderBlocks(t, st) {
  if (!t) return '';
  const groups = [];
  for (const line of t.split('\n')) {
    let kind = 'p', content = line, m;
    if (/^>\s?/.test(line)) { kind = 'quote'; content = line.replace(/^>\s?/, ''); }
    else if ((m = line.match(/^(#{1,3})\s+(\S.*)$/))) { groups.push({ kind: 'h', level: m[1].length, lines: [m[2]] }); continue; }
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { groups.push({ kind: 'hr', lines: [] }); continue; }
    else if ((m = line.match(/^(\s*)[-*•]\s+(.*)$/))) { kind = 'ul'; content = { depth: Math.min(3, m[1].length >> 1), text: m[2] }; }
    else if ((m = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) { kind = 'ol'; content = { depth: Math.min(3, m[1].length >> 1), n: Number(m[2]), text: m[3] }; }
    else if (/^\s*\|.*\|\s*$/.test(line)) kind = 'table';
    const last = groups.at(-1);
    if (last && last.kind === kind) last.lines.push(content); else groups.push({ kind, lines: [content] });
  }
  return groups.map(g => {
    if (g.kind === 'hr') return '<hr>';
    if (g.kind === 'h') return `<p class="h${g.level}">${inline(g.lines[0])}</p>`;
    if (g.kind === 'quote') return `<blockquote>${inline(g.lines.join('\n'))}</blockquote>`;
    if (g.kind === 'ul' || g.kind === 'ol') return `<${g.kind}${g.kind === 'ol' && g.lines[0].n > 1 ? ` start="${g.lines[0].n}"` : ''}>${g.lines.map(l => listItem(l, st)).join('')}</${g.kind}>`;
    if (g.kind === 'table') {
      const rows = g.lines.map(l => l.trim().slice(1, -1).split('|').map(c => c.trim()));
      if (rows.length > 1 && rows[1].every(c => /^:?-{2,}:?$/.test(c))) {
        return `<div class="tbl"><table><thead><tr>${rows[0].map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(2).map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      }
    }
    return `<p>${inline(g.lines.join('\n'))}</p>`;
  }).join('');
}
function listItem({ depth, text }, st) {
  const task = text.match(/^\[([ xX])\]\s+(.*)$/);
  const pad = depth ? ` style="margin-left:${depth * 20}px"` : '';
  if (!task) return `<li${pad}>${inline(text)}</li>`;
  const done = task[1] !== ' ';
  const box = st.tasks ? `<button type="button" class="tk" data-task="${st.task++}" role="checkbox" aria-checked="${done}">${icon('check')}</button>` : `<span class="tk" role="img" aria-label="${done ? 'fait' : 'à faire'}">${icon('check')}</span>`;
  return `<li class="task${done ? ' done' : ''}"${pad}>${box}<span>${inline(task[2])}</span></li>`;
}

const URL_RE = /https?:\/\/[^\s<>"`]+/g;
// Une ponctuation finale ne fait pas partie du lien ; une parenthèse fermante, seulement si elle y est ouverte
function trimUrl(u) {
  let end = u.length, extra = u.split(')').length - u.split('(').length; // parenthèses fermantes en trop
  for (; end; end--) {
    const c = u[end - 1];
    if (c === ')' && extra > 0) extra--;
    else if (!/[.,;:!?'»”*_~|\]}]/.test(c)) break;
  }
  return u.slice(0, end);
}
const link = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
function inline(t) {
  return t.split(/(`[^`\n]+`)/).map((seg, i) => {
    if (i % 2 === 1) return `<code class="inline" translate="no">${esc(seg.slice(1, -1))}</code>`;
    // Les liens sont mis de côté avant l'échappement, pour ne pas être réinterprétés (une adresse contient souvent des _ ou des *)
    const kept = [];
    const keep = html => `\u0000${kept.push(html) - 1}\u0000`;
    seg = seg.replace(/\u0000/g, '')
      .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => keep(link(href, label)))
      .replace(URL_RE, u => { const clean = trimUrl(u); return keep(link(clean, clean.length > 90 ? clean.slice(0, 87) + '…' : clean)) + u.slice(clean.length); });
    return esc(seg)
      .replace(/\|\|([^\n]+?)\|\|/g, '<span class="spoiler" role="button" tabindex="0" data-act="spoiler" aria-label="Texte caché : cliquer pour afficher">$1</span>')
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s.,!?;:)])/g, '$1<b>$2</b>')
      .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s.,!?;:)])/g, '$1<i>$2</i>')
      .replace(/(^|[\s(])~([^~\n]+)~(?=$|[\s.,!?;:)])/g, '$1<s>$2</s>')
      .replace(/(^|[\s(>])@([\w.\-À-ÿ]{1,60})/g, (m, sp, n) => {
        if (['tous', 'here', 'channel'].includes(n.toLowerCase())) return `${sp}<span class="mention all">@${n}</span>`;
        // « @awa. » en fin de phrase : le point n'est pas dans le pseudo
        let tail = '';
        while (n && !resolve.user(n) && /[.\-]$/.test(n)) { tail = n.at(-1) + tail; n = n.slice(0, -1); }
        const label = n && resolve.user(n);
        if (!label) return m;
        return `${sp}<span class="mention${n === resolve.me ? ' me' : ''}" data-user="${esc(n)}" role="button" tabindex="0">@${esc(label)}</span>${tail}`;
      })
      .replace(/(^|[\s(>])#([a-z0-9][a-z0-9\-_]{0,39})(?![\w-])/g, (m, sp, n) => resolve.channel(n)
        ? `${sp}<a class="chan-link" href="#/c/${n}">#${n}</a>` : m)
      .replace(/:([a-z0-9_+-]{2,32}):/g, (m, n) => emojiImg(n) || m)
      .replace(/\u0000(\d+)\u0000/g, (_, k) => kept[k]);
  }).join('');
}
export function emojiImg(name) {
  const url = resolve.emoji(name);
  return url ? `<img class="emoji" src="${esc(url)}" alt=":${esc(name)}:" title=":${esc(name)}:" loading="lazy">` : '';
}
// Emoji d'une réaction : caractère, ou emoji de l'équipe « :nom: »
export const emojiHtml = e => (/^:.+:$/.test(e) ? emojiImg(e.slice(1, -1)) || esc(e) : esc(e));

export const isEmojiOnly = t => {
  const s = (t || '').trim();
  if (!s || s.length > 120) return false;
  const left = s.replace(/:([a-z0-9_+-]{2,32}):/g, (m, n) => (resolve.emoji(n) ? '' : m)).trim();
  if (!left) return s.split(':').length < 12;
  return s.length <= 24 && !/[0-9#*]/.test(left) &&
    /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Emoji_Component}|\u200d|\ufe0f|\s)+$/u.test(left);
};
// Texte brut d'un message, pour les aperçus (notifications, liste des fils, recherche)
export const plainPreview = (t, n = 140) => String(t || '').replace(/```[\s\S]*?```/g, '[code]').slice(0, 4000).replace(/\|\|[^\n]+?\|\|/g, '▒▒▒')
  .replace(/\[([^\]\n]{1,200})\]\(https?:[^)\s]+\)/g, '$1').replace(/^\s*[-*•]\s+\[[ xX]\]\s+/gm, '☐ ').replace(/[*_~`>]/g, '')
  .replace(/@([\w.\-À-ÿ]+)/g, (m, u) => (resolve.user(u) ? '@' + resolve.user(u) : m)).replace(/\s+/g, ' ').trim().slice(0, n);
// Personnes mentionnées dans un texte (envoyées au serveur pour les notifications)
export function extractMentions(text, known) {
  const out = new Set();
  const plain = String(text || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
  for (let [, n] of plain.matchAll(/(?:^|[\s(])@([\w.\-À-ÿ]+)/g)) {
    if (['tous', 'here', 'channel'].includes(n.toLowerCase())) { out.add('here'); continue; }
    while (n && !known(n) && /[.\-]$/.test(n)) n = n.slice(0, -1);
    if (n && known(n)) out.add(n);
  }
  return [...out];
}
// Coche ou décoche la n-ième case d'un texte (mêmes règles que renderText : ce qui est dans un bloc de code ne compte pas)
export function toggleTask(text, index) {
  let i = -1;
  const parts = text.split('```');
  return parts.map((part, k) => (k % 2 === 1 && k < parts.length - 1 ? part : part.split('\n').map((line, n) => {
    if ((k && !n) || !/^\s*([-*•]|\d+[.)])\s+\[[ xX]\]\s+/.test(line) || ++i !== index) return line;
    return line.replace(/\[([ xX])\]/, (_, c) => (c === ' ' ? '[x]' : '[ ]'));
  }).join('\n'))).join('```');
}
