/**
 * Heavy work in the desktop app. The app's own part writes what runs to `activity.json`; the Console and the menu bar
 * write what the owner wants to `control.json`. Both are in OMA_DESKTOP_STATE_DIR, and a missing or broken file means
 * that nothing runs and nothing was asked for.
 */

import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import type { HeavyWorkStatus } from "@/lib/desktop/heavy-work";
import { ApiError } from "@/lib/server/shared/api-error";
import { isDesktop } from "@/lib/server/shared/desktop";
import { apiResponse, json, readJson, sameOriginPost } from "@/lib/server/shared/http";

const id = z.string().min(1).max(200);
const text = z.string().trim().min(1).transform((words) => words.slice(0, 200));
const task = z.object({
  id, title: text.catch("A big task"), campaign: text.nullish().catch(null).transform((name) => name ?? null),
  state: z.enum(["running", "paused", "waiting"]),
  reason: z.enum(["battery", "queue", "user", "memory"]).nullish().catch(null).transform((reason) => reason ?? null),
  progress: z.number().min(0).max(100).nullish().catch(null).transform((progress) => progress ?? null),
});
const activity = z.object({ items: z.array(z.unknown()).max(1000) });
const control = z.looseObject({ paused: z.boolean().catch(false), startNow: z.array(id).catch([]) });
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["pause", "resume"]) }), z.strictObject({ action: z.literal("start"), id }),
]);

const stateDir = () => process.env.OMA_DESKTOP_STATE_DIR?.trim();

async function read<T>(name: string, schema: z.ZodType<T>, empty: T): Promise<T> {
  const dir = stateDir();
  if (!dir) return empty;
  try {
    return schema.parse(JSON.parse(await readFile(join(dir, name), "utf8")));
  } catch {
    return empty;
  }
}

const readTasks = async () => (await read("activity.json", activity, { items: [] })).items
  .flatMap((item) => { const parsed = task.safeParse(item); return parsed.success ? [parsed.data] : []; });
const readControl = () => read("control.json", control, { paused: false, startNow: [] });

/** Readers never see half a file: it is written beside the old one, then takes its place. */
async function writeControl(value: z.infer<typeof control>) {
  const dir = stateDir();
  if (!dir) throw new ApiError(503, "OMA couldn’t save this. Close the app and open it again.");
  const next = join(dir, `.control-${randomUUID()}.tmp`);
  try {
    await writeFile(next, JSON.stringify(value), { mode: 0o600, flag: "wx" });
    await rename(next, join(dir, "control.json"));
  } catch {
    await rm(next, { force: true }).catch(() => {});
    throw new ApiError(503, "OMA couldn’t save this. Try again.");
  }
}

export async function readHeavyWork(): Promise<HeavyWorkStatus> {
  const [tasks, { paused, startNow }] = await Promise.all([readTasks(), readControl()]);
  return { paused, items: tasks.map((item) => ({ ...item, starting: item.state !== "running" && startNow.includes(item.id) })) };
}

/** GET tells what heavy work there is; POST pauses or resumes it, or starts one task on battery. */
export function heavyWorkResponse(call: Request, signedIn: () => Promise<unknown>): Promise<Response> {
  return apiResponse(async () => {
    if (!isDesktop()) return json({ error: "Not found." }, 404);
    if (!await signedIn()) return json({ error: "Sign in to see what OMA is working on." }, 401);
    if (call.method === "POST") {
      if (!sameOriginPost(call)) return json({ error: "Use this from the OMA app." }, 403);
      const asked = request.safeParse(await readJson(call));
      if (!asked.success) return json({ error: "Choose pause, resume or start." }, 422);
      const saved = await readControl();
      if (asked.data.action === "start") {
        const { id: wanted } = asked.data, tasks = await readTasks();
        if (!tasks.some((item) => item.id === wanted)) return json({ error: "This task has already ended." }, 409);
        // Tasks that ended leave the list, so it never grows.
        await writeControl({ ...saved, startNow: [...new Set([...saved.startNow.filter((old) => tasks.some((item) => item.id === old)), wanted])] });
      } else await writeControl({ ...saved, paused: asked.data.action === "pause" });
    }
    return json(await readHeavyWork());
  });
}
