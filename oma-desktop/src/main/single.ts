/** Only one OMA at a time: a second start brings the first one's window to the front and ends. */
export interface SingleApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', use: () => void): unknown;
}

/**
 * Undefined when another OMA already runs. Then nothing else may start here. Otherwise a function that takes what opens the window: it
 * is called for each second start, and at once when there was one before the window could open.
 */
export function onlyCopy(app: SingleApp): ((openWindow: () => void) => void) | undefined {
  if (!app.requestSingleInstanceLock()) return undefined;
  let missed = false, open = () => { missed = true; };
  app.on('second-instance', () => open());
  return openWindow => {
    open = openWindow;
    if (missed) open();
  };
}
