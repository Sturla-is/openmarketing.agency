import assert from "node:assert/strict";
import test from "node:test";

import { parseTaskGroup, taskGroup, taskGroupCounts } from "../lib/campaigns/campaign-task-groups";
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

test("a link opens the task list on one group, and an unknown group opens all of them", () => {
  assert.equal(campaignTasksPath("launch", "done"), "/campaigns/launch?view=tasks&status=done");
  assert.equal(campaignTasksPath("launch"), "/campaigns/launch?view=tasks");
  assert.equal(parseTaskGroup("done"), "done");
  assert.equal(parseTaskGroup("queued"), undefined);
  assert.equal(parseTaskGroup(null), undefined);
});
