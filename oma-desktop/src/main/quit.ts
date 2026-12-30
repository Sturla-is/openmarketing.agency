/** Quit: the parts stop first, and then the app ends. But a computer that shuts down never waits for that. */
export class Quit {
  private begun = false;
  private shutsDown = false;

  constructor(private readonly parts: { /** Once, right away. */ begin(): void; stop(): Promise<void>; exit(): void }) {}

  /** The computer shuts down or restarts, or the person logs out. */
  systemStops() { this.shutsDown = true; }

  /** For each time that the app is asked to quit. */
  asked(event: { preventDefault(): void }) {
    const first = !this.begun;
    this.begun = true;
    if (first) this.parts.begin();
    // Holding this up would stop the shutdown. The helper sees its input end, and stops every part by itself.
    if (this.shutsDown) return;
    event.preventDefault();
    if (first) void this.parts.stop().finally(() => this.parts.exit());
  }
}
