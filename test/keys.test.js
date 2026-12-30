// Clés de canal côté navigateur : un canal supprimé puis recréé pendant une déconnexion a une autre clé.
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('clé de canal : remplacée si elle a changé, oubliée si on ne l’a plus', async () => {
  globalThis.isSecureContext = true;
  const { E2E } = await import('../public/js/lib/e2e.js');
  const { state } = await import('../public/js/core/state.js');
  const K = await import('../public/js/core/keys.js');
  const { encKey } = await E2E.deriveFromPassword('x', E2E.randomB64(16));
  const me = await E2E.createIdentity(encKey);
  Object.assign(state, { me: 'awa', priv: me.priv, pub: me.pub });
  const hello = async ck => ({ mine: { projet: { from: 'awa', fromPub: me.pub, wrapped: await E2E.wrapChannelKey(me.priv, ck.raw, me.pub, 'projet') } }, holders: { projet: ['awa'] } });
  const k1 = await E2E.newChannelKey(), k2 = await E2E.newChannelKey();
  assert.deepEqual(await K.applyKeys(await hello(k1)), ['projet']);
  state.cache.projet = { messages: [] };
  assert.deepEqual(await K.applyKeys(await hello(k1)), []); // même clé, chiffrée autrement : rien à refaire
  assert.ok(state.cache.projet);
  assert.deepEqual(await K.applyKeys(await hello(k2)), ['projet']);
  assert.equal(state.cache.projet, undefined);
  const sent = await K.encryptFor('projet', { text: 'salut' });
  assert.equal((await E2E.decryptPayload(k2.key, sent, 'projet')).text, 'salut');
  await K.applyKeys({ mine: {}, holders: { projet: [] } }); // recréé, clé pas encore partagée avec nous
  assert.equal(K.hasKey('projet'), false);
});
