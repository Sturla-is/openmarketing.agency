/** Only one OMA at a time: a second start brings the first one's window to the front and ends. */
export interface SingleApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', use: () => void): unknown;
}

/** False when another OMA already runs. Then nothing else may start here. */
export function onlyCopy(app: SingleApp, showWindow: () => void): boolean {
  if (!app.requestSingleInstanceLock()) return false;
  app.on('second-instance', showWindow);
  return true;
}
