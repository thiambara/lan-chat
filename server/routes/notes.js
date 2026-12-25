// Notes partagées d'une conversation (compte rendu, liste de tâches, marche à suivre…), chiffrées comme les messages.
// Le serveur ne voit ni leur titre ni leur texte. Un numéro de version évite qu'une personne écrase sans le savoir
// ce qu'une autre vient d'écrire : la seconde reçoit un 409 avec la version à jour.
const crypto = require('crypto');
const M = require('../model');
const rt = require('../realtime');
const { route, fail, validEnc, cleanEnc, str } = require('../http');
const { MAX_NOTES } = require('../config');

function writable(me, ch) {
  if (!M.validConvo(ch) || !M.canSee(me, ch)) fail(404, 'Conversation introuvable');
  if (!M.isMember(me, ch)) fail(403, 'Rejoins le canal pour modifier ses notes');
  if (M.channel(ch)?.archived) fail(400, 'Ce canal est archivé : il est en lecture seule');
}
const noteOr404 = (me, id) => {
  const n = M.notes.get(id);
  if (!n || !M.canSee(me, n.channel)) fail(404, 'Note introuvable');
  return n;
};
route('GET', '/api/notes', ({ me, url }) => {
  const ch = url.searchParams.get('channel') || '';
  if (!M.canSee(me, ch)) fail(403, 'Accès refusé');
  return { notes: [...M.notes.values()].filter(n => n.channel === ch).sort((a, b) => b.updated - a.updated) };
});
route('POST', '/api/notes', async ({ me, body, ctx }) => {
  const b = await body();
  const channel = str(b.channel, 80);
  writable(me, channel);
  if (!validEnc(b.enc)) fail(400, 'Note non chiffrée refusée');
  if ([...M.notes.values()].filter(n => n.channel === channel).length >= MAX_NOTES) fail(400, `${MAX_NOTES} notes au maximum par conversation`);
  const now = Date.now();
  const n = { id: crypto.randomUUID(), channel, enc: cleanEnc(b.enc), version: 1, created: now, createdBy: me, updated: now, updatedBy: me };
  M.notes.set(n.id, n);
  await M.db.write(M.db.S.saveNote(n));
  rt.broadcast('note', n, channel);
  ctx.status = 201;
  return n;
});
route('PUT', '/api/notes/:id', async ({ me, params, body }) => {
  const b = await body();
  const n = noteOr404(me, params.id);
  writable(me, n.channel);
  if (!validEnc(b.enc)) fail(400, 'Note non chiffrée refusée');
  if (Number(b.version) !== n.version) fail(409, 'Cette note a été modifiée entre-temps', { note: n });
  Object.assign(n, { enc: cleanEnc(b.enc), version: n.version + 1, updated: Date.now(), updatedBy: me });
  await M.db.write(M.db.S.saveNote(n));
  rt.broadcast('note', n, n.channel);
  return n;
});
route('DELETE', '/api/notes/:id', async ({ me, params }) => {
  const n = noteOr404(me, params.id);
  writable(me, n.channel);
  if (n.createdBy !== me && !M.isAdmin(me) && !M.isDm(n.channel) && M.channel(n.channel).createdBy !== me) fail(403, 'Seule la personne qui a créé la note peut la supprimer');
  M.notes.delete(n.id);
  await M.db.write(M.db.S.deleteNote(n.id));
  rt.broadcast('note', { id: n.id, channel: n.channel, removed: true }, n.channel);
  return { ok: true };
});
