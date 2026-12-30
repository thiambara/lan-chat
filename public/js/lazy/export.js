// Export d'une conversation : tout l'historique est déchiffré dans le navigateur, puis enregistré dans un fichier.
import { state, nameOf, label } from '../core/state.js';
import { api } from '../core/api.js';
import { decryptAll } from '../core/keys.js';
import { fmtDay, fmtTime, fmtSize, sameDay } from '../lib/format.js';
import { toast } from '../ui/layer.js';

async function* history(ch) {
  let before = '';
  for (;;) {
    const r = await api(`/api/messages?channel=${encodeURIComponent(ch)}${before && `&before=${before}`}`);
    if (!r.messages.length) return;
    yield await decryptAll(r.messages) || r.messages;
    if (!r.hasMore) return;
    before = r.messages[0].id;
  }
}
const clean = m => ({
  id: m.id, date: new Date(m.ts).toISOString(), author: m.user, name: nameOf(m.user), text: m.locked ? null : m.text || '',
  ...(m.edited ? { edited: true } : {}), ...(m.pinned ? { pinned: true } : {}),
  ...(m.atts?.length ? { files: m.atts.map(f => ({ name: f.name, size: f.size, type: f.type })) } : {}),
  ...(m.poll ? { poll: m.poll } : {}), ...(Object.keys(m.reactions || {}).length ? { reactions: m.reactions } : {}),
  ...(m.replies ? { replies: m.replies.map(clean) } : {}),
});
export async function exportConvo(ch, format) {
  const done = toast('Export en cours…', { duration: 600000, key: 'export' });
  try {
    let all = [];
    for await (const page of history(ch)) all = [...page.map(m => m), ...all];
    for (const m of all) if (m.thread?.count) { m.replies = (await api(`/api/thread/${m.id}`)).replies; await decryptAll(m.replies); }
    let text;
    if (format === 'json') text = JSON.stringify({ conversation: label(ch), exported: new Date().toISOString(), by: state.me, messages: all.map(clean) }, null, 2);
    else {
      const one = (m, pad = '') => {
        const c = clean(m), lines = [c.text ?? '*Message chiffré, clé indisponible*', ...(c.files || []).map(f => `📎 ${f.name || 'fichier'} (${fmtSize(f.size || 0)})`), ...(c.poll ? [`📊 ${c.poll.question}`, ...c.poll.options.map(o => `- ${o}`)] : [])].filter(Boolean).join('\n');
        return `${pad}**${c.name}** · ${fmtTime(m.ts)}${c.edited ? ' (modifié)' : ''}\n${lines}`.replace(/\n/g, '\n' + pad) + '\n' + (m.replies || []).map(r => '\n' + one(r, pad + '> ')).join('');
      };
      let day = 0;
      text = `# ${label(ch)}\n\nExporté le ${new Date().toLocaleString('fr-FR')} par ${nameOf(state.me)} · ${all.length} messages\n`;
      for (const m of all) { if (!day || !sameDay(day, m.ts)) text += `\n## ${fmtDay(m.ts)}\n`; day = m.ts; text += '\n' + one(m); }
    }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/markdown' })), download: `${label(ch).replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'conversation'} ${new Date().toLocaleDateString('sv')}.${format}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    done(); toast(`${all.length} messages exportés`);
  } catch (e) { done(); toast(e.message); }
}
