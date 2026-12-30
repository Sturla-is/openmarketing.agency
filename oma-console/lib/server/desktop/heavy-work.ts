/**
 * Heavy work in the desktop app. The app's own part writes what runs to `activity.json`; the Console and the menu bar
 * write what the owner wants to `control.json`. Both are in OMA_DESKTOP_STATE_DIR, and a missing or broken file means
 * that nothing runs and nothing was asked for.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import type { ApiUser, Result } from "@/lib/auth/backend";
import { computerShares } from "@/lib/desktop/computer-share";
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
const activity = z.object({ items: z.array(z.unknown()).transform((items) => items.slice(0, 1000)) });
const control = z.looseObject({ paused: z.boolean().catch(false),
  startNow: z.array(z.unknown()).catch([]).transform((ids) => ids.flatMap((value) => id.safeParse(value).data ?? [])) });
/** The app follows the same rule: half, unless the file has a number from 10 to 100. */
const cpuPercent = z.number().min(10).max(100).catch(50);
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["pause", "resume"]) }), z.strictObject({ action: z.literal("start"), id }),
  z.strictObject({ action: z.literal("share"), percent: z.literal(computerShares.map(({ percent }) => percent)) }),
]);

const stateDir = () => process.env.OMA_DESKTOP_STATE_DIR?.trim();

/** A missing or broken file means the default. */
function parsed<T>(content: string | undefined, schema: z.ZodType<T>, empty: T): T {
  try {
    return content === undefined ? empty : schema.parse(JSON.parse(content));
  } catch {
    return empty;
  }
}

async function read<T>(name: string, schema: z.ZodType<T>, empty: T): Promise<T> {
  const dir = stateDir();
  return parsed(dir ? await readFile(join(dir, name), "utf8").catch(() => undefined) : undefined, schema, empty);
}

const nothingAsked: z.infer<typeof control> = { paused: false, startNow: [] };
const readTasks = async () => (await read("activity.json", activity, { items: [] })).items
  .flatMap((item) => { const checked = task.safeParse(item); return checked.success ? [checked.data] : []; });

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * One writer at a time, here and in the menu bar: who can make this folder has the turn, for less than a millisecond. A
 * program that died in its turn leaves the folder behind, so after two seconds it no longer counts.
 */
function inTurn(path: string, write: () => void) {
  const turn = `${path}.lock`, end = Date.now() + 4_000;
  for (;;) {
    try {
      mkdirSync(turn);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || Date.now() > end) throw error;
      const began = statSync(turn, { throwIfNoEntry: false })?.mtimeMs;
      if (began !== undefined && Math.abs(Date.now() - began) > 2_000) giveUp(turn);
      else Atomics.wait(pause, 0, 0, 2);
    }
  }
  try {
    write();
  } finally { giveUp(turn); }
}

function giveUp(turn: string) {
  try { rmdirSync(turn); } catch { /* The other program did it. */ }
}

/**
 * Changes what the owner wants, from what is saved at this moment. The menu bar writes the same file. It waits for its turn
 * too, and should the file still change before the new one could take its place, this starts again. Readers never see half
 * a file: it is written beside the old one, then takes its place.
 */
function changeControl(change: (saved: z.infer<typeof control>) => z.infer<typeof control>) {
  const dir = stateDir();
  if (!dir) throw new ApiError(503, "OMA couldn’t save this. Close the app and open it again.");
  const path = join(dir, "control.json"), next = join(dir, `.control-${randomUUID()}.tmp`);
  const saved = () => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error; // It is there but can't be read, so it isn't replaced either.
    }
  };
  try {
    inTurn(path, () => {
      for (let tries = 0; tries < 10; tries += 1) {
        const before = saved();
        writeFileSync(next, JSON.stringify(change(parsed(before, control, nothingAsked))), { mode: 0o600, flag: "wx" });
        if (saved() === before) return renameSync(next, path);
        rmSync(next);
      }
      throw new Error("The file kept changing.");
    });
  } catch {
    rmSync(next, { force: true });
    throw new ApiError(503, "OMA couldn’t save this. Try again.");
  }
}

export async function readHeavyWork(): Promise<HeavyWorkStatus> {
  const [tasks, { paused, startNow, ...rest }] = await Promise.all([readTasks(), read("control.json", control, nothingAsked)]);
  return { paused, cpuPercent: cpuPercent.parse(rest.cpuPercent), items: tasks.map((item) => ({ ...item, starting: item.state !== "running" && startNow.includes(item.id) })) };
}

/** How much of the computer OMA may use, for Settings; undefined outside the desktop app, which has no such setting. */
export async function readComputerShare() {
  return isDesktop() ? (await readHeavyWork()).cpuPercent : undefined;
}

/** Who is signed in, or null. When that couldn't be checked it says so: then the bar stays, which it doesn't after signing out. */
export async function owner(token: string | undefined, check: (token: string) => Promise<Result<ApiUser>>) {
  if (!token) return null;
  const answer = await check(token);
  if (!answer.ok && answer.error.status !== 401) throw new ApiError(503, "OMA couldn’t check who is signed in. Try again.");
  return answer.ok ? answer.data : null;
}

/** GET tells what heavy work there is; POST pauses or resumes it, starts one task on a low battery, or sets how much of the computer it may use. */
export function heavyWorkResponse(call: Request, signedIn: () => Promise<unknown>): Promise<Response> {
  return apiResponse(async () => {
    if (!isDesktop()) return json({ error: "Not found." }, 404);
    if (!await signedIn()) return json({ error: "Sign in to see what OMA is working on." }, 401);
    if (call.method === "POST") {
      if (!sameOriginPost(call)) return json({ error: "Use this from the OMA app." }, 403);
      const asked = request.safeParse(await readJson(call));
      if (!asked.success) return json({ error: "Choose pause, resume, start or share." }, 422);
      const { data } = asked;
      if (data.action === "start") {
        const wanted = data.id, tasks = await readTasks();
        if (!tasks.some((item) => item.id === wanted)) return json({ error: "This task has already ended." }, 409);
        // Tasks that ended leave the list, so it never grows.
        changeControl((saved) => ({ ...saved, startNow: [...new Set([...saved.startNow.filter((old) => tasks.some((item) => item.id === old)), wanted])] }));
      } else if (data.action === "share") changeControl((saved) => ({ ...saved, cpuPercent: data.percent }));
      else changeControl((saved) => ({ ...saved, paused: data.action === "pause" }));
    }
    return json(await readHeavyWork());
  });
}
