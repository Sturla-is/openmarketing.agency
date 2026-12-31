/** Desktop mode: OMA as an app on the owner's own computer. The app starts the Console with OMA_DESKTOP=1; without it nothing changes. */
export function isDesktop(): boolean {
  return process.env.OMA_DESKTOP === "1";
}
