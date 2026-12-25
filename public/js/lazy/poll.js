// Création d'un sondage : question, choix, un ou plusieurs votes par personne.
import { $, $$, h, icon } from '../lib/dom.js';
import { modal, toast } from '../ui/layer.js';

export function pollBuilder(question = '') {
  return new Promise(resolve => {
    let result = null;
    const m = modal({
      title: 'Nouveau sondage',
      body: `<label class="field"><span>Question</span><input class="p-q" maxlength="200" placeholder="On déjeune où vendredi ?"></label>
        <div class="field"><span>Choix</span><div class="p-opts"></div><button type="button" class="btn sm ghost" data-add>${icon('plus', 'sm')}Ajouter un choix</button></div>
        <label class="switch-row"><span><b>Plusieurs réponses possibles</b><small>Sinon, voter pour un choix retire le précédent</small></span><input type="checkbox" class="switch p-multi"></label>`,
      foot: '<button type="button" class="btn" data-close>Annuler</button><button type="button" class="btn primary" data-ok>Publier le sondage</button>',
      onClose: () => resolve(result),
    });
    const q = $('.p-q', m.el), box = $('.p-opts', m.el), add = $('[data-add]', m.el);
    q.value = question;
    const sync = () => {
      const rows = $$('.p-opt', box);
      rows.forEach((r, i) => { $('input', r).placeholder = `Choix ${i + 1}`; $('button', r).hidden = rows.length <= 2; });
      add.hidden = rows.length >= 10;
    };
    const addRow = focus => {
      const row = h(`<div class="p-opt"><input maxlength="120"><button type="button" class="icon-btn" aria-label="Retirer ce choix">${icon('x', 'sm')}</button></div>`);
      $('button', row).onclick = () => { row.remove(); sync(); };
      $('input', row).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const next = row.nextElementSibling; if (next) $('input', next).focus(); else if (!add.hidden) addRow(true); } });
      box.appendChild(row); sync();
      if (focus) $('input', row).focus();
    };
    addRow(); addRow();
    add.onclick = () => addRow(true);
    $('[data-ok]', m.el).onclick = () => {
      const options = [...new Set($$('.p-opt input', box).map(i => i.value.trim()).filter(Boolean))];
      if (!q.value.trim()) { q.focus(); return toast('Écris la question'); }
      if (options.length < 2) return toast('Il faut au moins deux choix différents');
      result = { question: q.value.trim(), options, single: !$('.p-multi', m.el).checked };
      m.close();
    };
  });
}
