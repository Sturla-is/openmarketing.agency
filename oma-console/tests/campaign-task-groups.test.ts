import assert from "node:assert/strict";
import test from "node:test";

import { parseTaskGroup, taskGroup, taskGroupCounts, tasksDone } from "../lib/campaigns/campaign-task-groups";
import { campaignTasksPath } from "../lib/shared/console-links";

test("groups each Kanban status as done, in progress, to do or needs attention", () => {
  assert.equal(taskGroup("done"), "done");
  assert.equal(taskGroup("running"), "running");
  for (const status of ["blocked", "review", "failed", "triage"]) assert.equal(taskGroup(status), "attention", status);
  for (const status of ["todo", "ready", "archived_later"]) assert.equal(taskGroup(status), "todo", status);
});

test("counts a board's statuses by group", () => {
  const counts = { done: 7, running: 1, review: 1, blocked: 2, todo: 3, ready: 1 };
  assert.deepEqual(taskGroupCounts(counts), { all: 15, done: 7, running: 1, attention: 3, todo: 4 });
});

test("says how far a board is in words, with what waits for the owner among what's left", () => {
  assert.equal(tasksDone({ done: 14, blocked: 1, running: 1 }), "14 tasks done, 2 left");
  assert.equal(tasksDone({ done: 1, todo: 3 }), "1 task done, 3 left");
  assert.equal(tasksDone({ done: 0, ready: 3 }), "No tasks done yet, 3 left");
  assert.equal(tasksDone({ done: 14 }), "All 14 tasks done");
  assert.equal(tasksDone({ done: 1 }), "1 task done");
  assert.equal(tasksDone({}), "No tasks yet");
});

test("a link opens the task list on one group, and an unknown group opens all of them", () => {
  assert.equal(campaignTasksPath("launch", "done"), "/campaigns/launch?view=tasks&status=done");
  assert.equal(campaignTasksPath("launch"), "/campaigns/launch?view=tasks");
  assert.equal(parseTaskGroup("done"), "done");
  assert.equal(parseTaskGroup("queued"), undefined);
  assert.equal(parseTaskGroup(null), undefined);
});
