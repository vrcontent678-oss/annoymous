'use strict';
const $ = (id) => document.getElementById(id);
let now = null;

const answer = (ok) => { if (now) window.annoymous.answer({ id: now.id, ok, block: $('block-box').checked }); now = null; };

window.annoymous.onDialog((d) => {
  now = d;
  $('card').hidden = true;
  if (!d) return;
  document.body.dataset.color = d.color;
  document.body.className = `${d.page ? 'page' : ''} ${d.danger ? 'danger' : ''}`;
  $('title').textContent = d.title; // text only, never HTML
  $('text').textContent = d.text;
  $('text').scrollTop = 0;
  $('ok').textContent = d.button;
  $('cancel').hidden = !d.cancel;
  $('block').hidden = !d.canBlock;
  $('block-box').checked = false;
  $('card').hidden = false;
  // For the browser's own questions Enter means Cancel, so nothing is deleted or allowed by accident.
  (d.page ? $('ok') : $('cancel')).focus();
});
$('card').onsubmit = (e) => { e.preventDefault(); answer(true); };
$('cancel').onclick = () => answer(false);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });
