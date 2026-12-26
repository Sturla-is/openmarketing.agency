/** The session sandbox's state, as Settings shows it. */

import { z } from "zod";

/**
 * `unavailable`: it is switched on but doesn't run, and `reason` says why. `unknown`: the host didn't say.
 */
export const sandboxStatus = z.object({
  state: z.enum(["on", "off", "unavailable", "unknown"]),
  reason: z.string().optional(),
});
export type SandboxStatus = z.infer<typeof sandboxStatus>;
