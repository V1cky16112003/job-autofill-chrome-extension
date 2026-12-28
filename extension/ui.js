// Small helpers and the page stack, as in iOS Settings.
export const $ = (id) => document.getElementById(id);
export const make = (tag, props, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};

let opener; // the row that opened the page, so Back returns focus to it
/** Opens a page, or goes back to the main one. */
export function openPage(id) {
  for (const page of document.querySelectorAll('.sub')) {
    page.classList.toggle('open', page.id === id);
    page.inert = page.id !== id;
  }
  document.body.classList.toggle('pushed', !!id);
  for (const page of document.querySelectorAll('.gate, #root, #dock')) page.inert = !!id;
  if (id) $(id).scrollTop = 0;
  (id ? $(id).querySelector('.back') : opener)?.focus({ preventScroll: true });
}
/** Back from the open page. Some pages lie under another one. */
export const goBack = () => openPage(document.querySelector('.sub.open .back')?.dataset.back);
for (const row of document.querySelectorAll('[data-open]')) {
  row.onclick = () => {
    if ($('root').contains(row)) opener = row;
    openPage(row.dataset.open);
  };
}
for (const back of document.querySelectorAll('.back')) back.onclick = goBack;
document.addEventListener('keydown', (e) => e.key === 'Escape' && document.body.classList.contains('pushed') && goBack());
