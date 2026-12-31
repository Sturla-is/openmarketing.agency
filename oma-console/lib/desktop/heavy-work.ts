/** Heavy work on the owner's computer, such as rendering a video, and what the bar at the top of the app says about it. */

export const DESKTOP_ACTIVITY_PATH = "/api/desktop/activity";

/** `reason`: why it isn't running; `battery` means that the battery is low. `starting`: the owner asked for it on battery and it hasn't begun yet. */
export type HeavyTask = {
  id: string; title: string; campaign: string | null; state: "running" | "paused" | "waiting";
  reason: "battery" | "queue" | "user" | "memory" | null; progress: number | null; starting: boolean;
};
/** `paused`: the owner paused all heavy work. `cpuPercent`: how much of the computer all of it together may use. */
export type HeavyWorkStatus = { paused: boolean; cpuPercent: number; items: HeavyTask[] };
export type HeavyWorkRequest = { action: "pause" } | { action: "resume" } | { action: "start"; id: string }
  | { action: "share"; percent: number };

const order: HeavyTask["state"][] = ["running", "paused", "waiting"];
const whyWaiting: Record<NonNullable<HeavyTask["reason"]>, string> = {
  battery: "Battery is low. Waits until you plug in", queue: "Waits for another video", memory: "Waits for free memory. Close other apps to help",
  // The owner let it go on already (else `paused` is on), and the app is about to.
  user: "Starting",
};

/**
 * The one task the bar shows, how many more there are, what it says about the task, and its button. "Paused" and Resume come
 * together, and only while the owner's pause is on: that pause is all Resume takes back.
 */
export function heavyWorkBar({ paused, items }: HeavyWorkStatus) {
  const [task, ...more] = [...items].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  if (!task) return;
  const running = task.state === "running" && !paused;
  const note = running ? undefined : paused ? "Paused" : task.starting ? "Starting" : task.reason ? whyWaiting[task.reason] : "Starts soon";
  const button: "pause" | "resume" | "start" = paused ? "resume"
    : !running && task.reason === "battery" && !task.starting ? "start" : "pause";
  return { task, more, running, note, button };
}
