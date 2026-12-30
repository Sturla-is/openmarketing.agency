/**
 * What moves with a role's pages from one browser to the other. Sign-ins move through Camofox's saved profile. A page is
 * opened again at its address, so what was typed in its form would be lost: these two scripts carry it over. The values
 * stay in memory and are never logged.
 */

const FIELDS = `[...document.querySelectorAll('input, textarea, select')]`;

export const readFields = `(() => JSON.stringify(${FIELDS}.map((field, at) => ({ at, name: field.name, type: field.type,
  value: field.type === 'checkbox' || field.type === 'radio' ? field.checked : field.type === 'file' || field.type === 'hidden' ? undefined : field.value }))
  .filter((field) => field.value !== undefined && field.value !== '' && field.value !== false)))()`;

export const writeFields = (fields) => `(() => {
  const all = ${FIELDS};
  for (const { at, name, type, value } of ${JSON.stringify(fields)}) {
    const field = all[at];
    if (!field || field.name !== name || field.type !== type) continue;
    const tick = typeof value === 'boolean', kind = Object.getPrototypeOf(field);
    // Through the element's own setter, so that a page built with React notices.
    Object.getOwnPropertyDescriptor(kind, tick ? 'checked' : 'value')?.set?.call(field, value);
    for (const event of ['input', 'change']) field.dispatchEvent(new Event(event, { bubbles: true }));
  }
})()`;
