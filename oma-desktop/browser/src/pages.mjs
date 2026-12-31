/**
 * What moves with a role's pages from one browser to the other. Sign-ins move through Camofox's saved profile. A page is
 * opened again at its address, so what was typed in its form would be lost: these two scripts carry it over. The values
 * stay in memory and are never logged.
 */

const FIELDS = `[...document.querySelectorAll('input, textarea, select')]`;
// A page may build its form again, and then this long and this often its text is put back.
const WATCH_MS = 10_000, TIMES = 3;

/** Each field says too which one it is (`nth`) of how many (`of`) with its name and type: a page may give it another `id`, or none. */
export const readFields = `(() => { const all = ${FIELDS}; return JSON.stringify(all.map((field, at) => ({ at, id: field.id, name: field.name, type: field.type,
  value: field.type === 'checkbox' || field.type === 'radio' ? field.checked : field.type === 'file' || field.type === 'hidden' ? undefined : field.value }))
  .filter((field) => field.value !== undefined && field.value !== '' && field.value !== false)
  .map((field) => { const alike = all.filter(({ name, type }) => name === field.name && type === field.type); return { ...field, nth: alike.indexOf(all[field.at]), of: alike.length }; })); })()`;

/**
 * Answers with the fields that the page doesn't have yet. `again` is a later try: somebody may have typed in the page by now,
 * so it writes only where nothing has changed. When the page then replaces a field with an empty one, that gets what the
 * field had at last, until somebody does anything in the page: from then on it is theirs.
 */
export const writeFields = (fields, again = false) => `(() => {
  const placed = new Map();
  const find = ({ at, id, name, type, nth, of }) => {
    const all = ${FIELDS}, alike = all.filter((field) => field.name === name && field.type === type), same = alike.filter((field) => id && field.id === id);
    if (same.length === 1) return same[0];
    const there = alike[nth];
    if (alike.length === of && (!id || !there.id || there.id === id)) return there;
    return alike.includes(all[at]) && all[at].id === id ? all[at] : undefined;
  };
  const untouched = (field) => field.options ? field.selectedIndex < 1 || field.options[field.selectedIndex].defaultSelected
    : field.type === 'checkbox' || field.type === 'radio' ? field.checked === field.defaultChecked : field.value === field.defaultValue;
  const put = (saved, careful, value = saved.value) => {
    const field = find(saved), times = placed.get(saved)?.times ?? 0, tick = typeof value === 'boolean';
    if (!field) return false;
    const write = !careful || untouched(field);
    placed.set(saved, { field, times: times + write });
    if (!write || times >= ${TIMES}) return true;
    // Through the element's own setter, so that a page built with React notices.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), tick ? 'checked' : 'value')?.set?.call(field, value);
    for (const event of ['input', 'change']) field.dispatchEvent(new Event(event, { bubbles: true }));
    return true;
  };
  const missing = ${JSON.stringify(fields)}.filter((saved) => !put(saved, ${again}));
  const watch = new MutationObserver(() => {
    for (const [saved, { field }] of placed) {
      if (field.isConnected) continue;
      const last = typeof saved.value === 'boolean' ? field.checked : field.value;
      if (last) put(saved, true, last); else placed.delete(saved);
    }
  });
  // Not 'input': the browser takes our own events for real ones, because Camofox's scripts have its rights.
  const acts = ['beforeinput', 'keydown', 'pointerdown'], person = ({ isTrusted }) => isTrusted && end();
  const end = () => { watch.disconnect(); for (const act of acts) document.removeEventListener(act, person, true); };
  watch.observe(document, { childList: true, subtree: true });
  for (const act of acts) document.addEventListener(act, person, true);
  setTimeout(end, ${WATCH_MS});
  return JSON.stringify(missing);
})()`;
