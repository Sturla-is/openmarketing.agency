/** Heavy work on the owner's computer, such as rendering a video, and what the bar at the top of the app says about it. */

export const DESKTOP_ACTIVITY_PATH = "/api/desktop/activity";

/** `reason`: why it isn't running. `starting`: the owner asked for it on battery and it hasn't begun yet. */
export type HeavyTask = {
  id: string; title: string; campaign: string | null; state: "running" | "paused" | "waiting";
  reason: "battery" | "queue" | "user" | "memory" | null; progress: number | null; starting: boolean;
};
/** `paused`: the owner paused all heavy work. */
export type HeavyWorkStatus = { paused: boolean; items: HeavyTask[] };
export type HeavyWorkRequest = { action: "pause" } | { action: "resume" } | { action: "start"; id: string };

const order: HeavyTask["state"][] = ["running", "paused", "waiting"];
const whyWaiting: Record<NonNullable<HeavyTask["reason"]>, string> = {
  battery: "Waits until you plug in", queue: "Waits for another video", memory: "Waits for free memory. Close other apps to help", user: "Paused",
};

/** The one task the bar shows, how many more there are, what it says about the task, and its button. */
export function heavyWorkBar({ paused, items }: HeavyWorkStatus) {
  const [task, ...more] = [...items].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  if (!task) return;
  const running = task.state === "running" && !paused;
  const battery = !paused && !running && task.reason === "battery";
  const note = running ? undefined : paused ? "Paused" : task.starting ? "Starting" : task.reason ? whyWaiting[task.reason]
    : task.state === "paused" ? "Paused" : "Starts soon";
  const button: "pause" | "resume" | "start" | undefined = paused || (task.state === "paused" && task.reason === "user") ? "resume"
    : battery ? task.starting ? undefined : "start" : "pause";
  return { task, more, running, note, button };
}
