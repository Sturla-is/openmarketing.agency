/**
 * Campaign progress: `read_campaign_progress` (tasks, jobs, budget and recent publications, or one task's activity),
 * drawn as the Console's Tasks view draws it (components/campaigns/campaign-progress.tsx, campaign-pages.css).
 */

import type { WidgetSource } from "./types";

export const progressWidget: WidgetSource = {
  title: "OMA campaign progress",
  description: "A campaign's tasks by status, its model budget and its recent publications.",
  script: `
(function () {
  var O = window.OMA, h = O.h, str = O.str, list = O.list, svg = O.svg;
  var args = null, status = null, loadedAt = Date.now();
  var filter = "all", expanded = null, activity = {}, shown = 20;
  /** A Console-hosted design-system picture, or nothing when OMA doesn't know its own address. */
  function picture(path, className) {
    var src = O.consoleLink(path);
    return src ? h("img", { class: className, src: src, alt: "", "aria-hidden": "true", onError: function (event) { event.target.remove(); } }) : null;
  }

  // ---- Icons (lucide-react path data)
  function icon(paths, size, stroke) {
    return svg("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": stroke || 2,
      "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "oa-icon" },
      paths.map(function (d) { return svg("path", { d: d }); }));
  }
  var REFRESH = ["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5"];
  var CHEVRON = ["m6 9 6 6 6-6"];

  // ---- Time, as the Console words it
  function toDate(value) { return O.toDate(value); }
  /** relativeTime of lib/shared/relative-time.ts: "5 min ago", "in 3 h". */
  function relative(value) {
    var date = toDate(value);
    if (!date) return "";
    var units = [[60, "s"], [60, "min"], [24, "h"], [7, "day"], [Infinity, "week"]];
    var n = Math.round((date.getTime() - Date.now()) / 1000);
    var future = n > 0;
    n = Math.abs(n);
    if (n < 45) return future ? "in a moment" : "just now";
    var unit = "s";
    for (var i = 0; i < units.length; i++) { unit = units[i][1]; if (n < units[i][0]) break; n = Math.round(n / units[i][0]); }
    var text = n + " " + unit + (n !== 1 && (unit === "day" || unit === "week") ? "s" : "");
    return future ? "in " + text : text + " ago";
  }
  function timeNode(value, text) {
    var date = toDate(value);
    return date ? h("time", { datetime: date.toISOString(), title: O.dateTime(date), text: text }) : null;
  }

  function currentArgs() { return args || Object.assign({}, O.view.input || {}); }
  function load(next, button) {
    status = { text: "Loading…", tone: "busy" };
    if (button) button.disabled = true;
    O.render();
    O.callTool("read_campaign_progress", next).then(function (answer) {
      args = next; status = null; loadedAt = Date.now(); activity = {};
      O.show(answer.result);
    }, function (error) {
      status = { text: error.message, tone: "error" };
      O.render();
    });
  }
  function problem() { return status && status.tone === "error" ? h("p", { class: "oa-problem", role: "alert", text: status.text }) : null; }
  function busy() { return Boolean(status && status.tone === "busy"); }

  // ---- Progress (components/campaigns/campaign-progress.tsx)
  var NAMES = { running: "In progress", ready: "Ready", todo: "To do", triage: "Triage", review: "In review",
    pending_approval: "Needs approval", ok: "Succeeded", error: "Failed", delivery_failed: "Delivery failed",
    claimed: "Agent started", completed: "Completed", gave_up: "Retries exhausted", rate_limited: "Waiting to try again" };
  function label(value) {
    value = str(value);
    if (Object.prototype.hasOwnProperty.call(NAMES, value)) return NAMES[value];
    return value ? value.charAt(0).toUpperCase() + value.slice(1).split("_").join(" ") : "Unknown";
  }
  /** An agent's id as a name, as the tasks widget writes it: "social__writer" is "Writer". */
  function agentName(id) {
    id = str(id);
    var role = id.split("__").pop() || id;
    return role.split(/[-_]+/).filter(Boolean).map(function (word) { return word.charAt(0).toUpperCase() + word.slice(1); }).join(" ") || id;
  }
  var GROUPS = [["attention", "Needs attention"], ["running", "In progress"], ["todo", "To do"], ["done", "Done"]];
  function group(status) {
    if (status === "running" || status === "done") return status;
    if (status === "blocked" || status === "review" || status === "failed" || status === "triage") return "attention";
    return "todo";
  }
  var BOARD = {
    unconfigured: "This campaign has no Kanban board yet. Starting a draft creates its board.",
    missing: "The saved Kanban board is missing or archived.",
    ambiguous: "More than one Kanban board has the saved name. Set a specific board ID in the campaign configuration.",
    unavailable: "The Kanban board is unavailable. Refresh to try again."
  };
  function failureLine(task) {
    var failure = str(task.failure);
    if (!failure || (task.waiting && task.status === "running")) return "";
    return task.waiting ? failure : "Latest failure · " + failure;
  }
  function plain(text) { return str(text).replace(/[*_#>]+/g, "").replace(/\\[([^\\]]*)\\]\\([^)]*\\)/g, "$1").trim(); }
  function taskInfo(task) {
    if (task.status === "done" && task.completedAt) return ["Completed ", timeNode(task.completedAt, relative(task.completedAt))];
    if (task.status === "running" && task.startedAt) return ["Started ", timeNode(task.startedAt, relative(task.startedAt))];
    if (task.createdAt) return ["Added ", timeNode(task.createdAt, relative(task.createdAt))];
    return null;
  }
  function taskDetail(task) {
    return [
      task.userSummary || task.body ? h("p", { class: "oa-text", text: str(task.userSummary) || str(task.body) }) : null,
      task.blockReason ? h("div", { class: "oa-warning" }, [h("strong", { text: "Needs you" }), h("p", { class: "oa-text", text: task.blockReason })]) : null,
      task.result ? h("div", {}, [h("h4", { text: "Result" }), h("p", { class: "oa-text", text: task.result })]) : null,
      list(task.runs).length ? h("div", {}, [h("h4", { text: "Recent run attempts" }), h("ul", { class: "oa-list" }, list(task.runs).map(function (run) {
        var at = run.endedAt || run.startedAt;
        return h("li", {}, [
          h("div", { class: "oa-row" }, [h("strong", { text: label(run.outcome || run.status) }), run.profile ? h("span", { text: agentName(run.profile) }) : null,
            timeNode(at, O.dateTime(toDate(at)))]),
          run.error ? h("p", { class: "oa-warning", text: run.error }) : null,
          run.summary && run.summary !== task.result ? h("p", { class: "oa-text", text: run.summary }) : null
        ]);
      }))]) : null,
      list(task.events).length ? h("div", {}, [h("h4", { text: "Recent task events" }), h("ol", { class: "oa-list" }, list(task.events).map(function (event) {
        return h("li", { class: "oa-row" }, [h("span", { text: label(event.kind) }), timeNode(event.at, O.dateTime(toDate(event.at)))]);
      }))]) : null,
      !task.body && !str(task.userSummary).trim() && !task.blockReason && !task.result && !list(task.runs).length && !list(task.events).length
        ? h("p", { text: "This task has no recorded activity yet." }) : null
    ];
  }
  function openTask(id, taskId) {
    expanded = expanded === taskId ? null : taskId;
    if (expanded && !activity[taskId]) {
      activity[taskId] = { loading: true };
      O.callTool("read_campaign_progress", { id: id, task: taskId }).then(function (answer) {
        activity[taskId] = { data: answer.data };
        O.render();
      }, function (error) {
        activity[taskId] = { error: error.message };
        O.render();
      });
    }
    O.render();
  }
  function progressHeader() {
    var refresh = h("button", { type: "button", class: "oa-cushion", disabled: busy(), onClick: function () { load(currentArgs(), refresh); } },
      [h("span", { class: busy() ? "oa-spin" : "oa-still" }, icon(REFRESH, 15)), "Refresh"]);
    var failed = status && status.tone === "error";
    return h("header", { class: "oa-progress-header" }, [
      h("div", {}, [h("h2", { text: "Tasks" }),
        h("p", { class: "oa-live", "data-error": failed ? "" : null }, [h("span", { "aria-hidden": "true" }),
          busy() ? "Loading…" : failed ? "Couldn’t refresh" : "Live", busy() ? null : " · updated " + relative(loadedAt)])]),
      str(currentArgs().id) ? refresh : null
    ]);
  }
  function budgetAlert(budget) {
    var link = O.consoleLink("/settings/agents");
    return h("section", { class: "oa-alert", role: "alert" }, [
      picture("/design-system/objects/lifebuoy.webp", "oa-object"),
      h("div", {}, [h("strong", { text: "Campaign work is paused" }), h("span", { text: str(budget.text) })]),
      link ? h("button", { type: "button", class: "oa-cushion oa-navy", opens: link, text: "Model settings" }) : null
    ]);
  }
  function taskList(id, tasks, totals) {
    var order = { attention: 0, running: 1, todo: 2, done: 3 };
    var filtered = tasks.filter(function (task) { return filter === "all" || group(str(task.status)) === filter; })
      .sort(function (a, b) { return order[group(str(a.status))] - order[group(str(b.status))]; });
    var choose = function (value) { filter = value; shown = 20; expanded = null; O.render(); };
    var current = GROUPS.filter(function (g) { return g[0] === filter; })[0];
    return [
      h("div", { class: "oa-summary", role: "group", "aria-label": "Filter tasks by status" }, GROUPS.map(function (g) {
        return h("button", { type: "button", "data-group": g[0], "aria-pressed": filter === g[0] ? "true" : "false", disabled: totals[g[0]] === 0 && filter !== g[0],
          onClick: function () { choose(filter === g[0] ? "all" : g[0]); } },
          [h("span", { class: "oa-summary-label", text: g[1] }), h("span", { class: "oa-summary-count", text: String(totals[g[0]]) })]);
      })),
      h("div", { class: "oa-tools" }, h("p", {}, filter === "all" ? "All " + totals.all + " tasks" : [filtered.length + " of " + totals.all + " tasks · " + (current ? current[1] : ""),
        " · ", h("button", { type: "button", class: "oa-link-button", text: "Show all", onClick: function () { choose("all"); } })])),
      !filtered.length ? h("p", { class: "oa-progress-empty", text: "No tasks match this status." }) : null,
      h("ul", { class: "oa-tasks" }, filtered.slice(0, shown).map(function (task) {
        var taskId = str(task.id);
        var open = Boolean(taskId) && expanded === taskId;
        var failure = failureLine(task);
        var state = open ? activity[taskId] || {} : null;
        return h("li", { "data-open": open ? "" : null }, [
          h("button", { type: "button", class: "oa-task", "aria-label": (str(task.title) || "Untitled task") + ", " + label(task.status), "aria-expanded": open ? "true" : "false", disabled: !taskId || !id,
            onClick: function () { openTask(id, taskId); } }, [
            h("span", { class: "oa-task-dot", "data-group": group(str(task.status)), "aria-hidden": "true" }),
            h("span", { class: "oa-task-title", text: str(task.title) || "Untitled task" }),
            h("span", { class: "oa-state", "data-state": str(task.status), text: label(task.status) }),
            h("span", { class: "oa-chevron" }, icon(CHEVRON, 16)),
            h("span", { class: "oa-task-meta" }, [h("span", { text: agentName(task.assignee) || "Unassigned" }), h("span", {}, taskInfo(task))])
          ]),
          task.summary || failure ? h("p", { class: failure ? "oa-warning" : "oa-preview", text: failure || plain(task.summary) }) : null,
          open ? h("div", { class: "oa-task-detail" }, state.loading ? h("p", { class: "oa-muted", text: "Loading task activity…" })
            : state.error ? h("p", { class: "oa-problem", text: state.error }) : taskDetail(O.isObject(state.data) ? state.data : {})) : null
        ]);
      })),
      filtered.length > shown ? h("button", { type: "button", class: "oa-cushion oa-more", text: "Show " + Math.min(20, filtered.length - shown) + " more tasks",
        onClick: function () { shown += 20; O.render(); } }) : null
    ];
  }
  function progress(data) {
    var id = str(currentArgs().id);
    var board = O.isObject(data.board) ? data.board : {};
    var tasks = board.state === "ready" ? list(board.tasks) : [];
    var totals = { all: tasks.length, attention: 0, running: 0, todo: 0, done: 0 };
    tasks.forEach(function (task) { totals[group(str(task.status))]++; });
    var jobs = data.schedule ? list(data.schedule.jobs) : [];
    var next = jobs.map(function (job) { return { job: job, at: toDate(job.nextRun) }; }).filter(function (j) { return j.at; })
      .sort(function (a, b) { return a.at.getTime() - b.at.getTime(); })[0];
    var pubs = O.isObject(data.publications) ? data.publications : { state: "unavailable" };
    var items = pubs.state === "ready" ? list(pubs.items) : [];
    var approvals = id ? O.consoleLink("/approvals?campaign=" + encodeURIComponent(id)) : "";
    return h("section", { class: "oa-progress" }, [
      data.modelBudget && data.modelBudget.text ? budgetAlert(data.modelBudget) : null,
      progressHeader(),
      problem(),
      board.state && board.state !== "ready" ? h("p", { class: "oa-progress-empty", text: BOARD[board.state] || "The Kanban board is unavailable." })
        : !tasks.length ? h("div", { class: "oa-empty-state" }, h("p", {}, [h("strong", { text: "No tasks yet." }), " Tasks appear here as the campaign’s agents add them to Kanban."]))
        : taskList(id, tasks, totals),
      h("div", { class: "oa-panels" }, [
        h("section", { class: "oa-panel" }, [
          h("header", {}, [h("h3", { text: "Scheduled jobs" }), next ? h("span", { class: "oa-next" }, ["Next ", timeNode(next.job.nextRun, relative(next.job.nextRun))]) : null]),
          data.schedule && data.schedule.state === "partial" ? h("p", { text: "Some schedule details are unavailable." }) : null,
          !(data.schedule && data.schedule.state === "partial") && !jobs.length ? h("p", { class: "oa-panel-empty", text: "No scheduled jobs." }) : null,
          jobs.length ? h("ul", { class: "oa-list" }, jobs.map(function (job) {
            return h("li", { class: "oa-job" }, [
              h("div", { class: "oa-row oa-job-title" }, [h("strong", { text: str(job.name) || str(job.id) }),
                job.state ? h("span", { class: "oa-state", "data-state": str(job.state), text: label(job.state) }) : null]),
              h("div", { class: "oa-row oa-job-times" }, [
                job.agent ? h("span", { text: agentName(job.agent) }) : null,
                job.schedule ? h("span", { title: str(job.schedule), text: str(job.schedule) }) : null,
                job.timezone ? h("span", { text: str(job.timezone) }) : null,
                job.repeat ? h("span", { text: job.repeat + (job.repeat === 1 ? " run" : " runs") }) : null,
                job.nextRun ? h("span", {}, ["Next ", timeNode(job.nextRun, relative(job.nextRun)) || str(job.nextRun)]) : null,
                job.lastRun ? h("span", {}, ["Last ", timeNode(job.lastRun, relative(job.lastRun)) || str(job.lastRun), job.lastStatus ? " · " + label(job.lastStatus) : null]) : null
              ])
            ]);
          })) : null
        ]),
        h("section", { class: "oa-panel" }, [
          h("header", {}, [h("h3", { text: "Recent publications" }),
            approvals ? h("button", { type: "button", class: "oa-panel-link", text: "Open approvals", opens: approvals }) : null]),
          pubs.state !== "ready" ? h("p", { text: "Publication activity is unavailable." })
            : !items.length ? h("p", { class: "oa-panel-empty", text: pubs.skipped ? "Publication previews could not be read." : "No publications yet." })
            : h("ul", { class: "oa-list" }, items.map(function (item) {
              return h("li", { class: "oa-row" }, [h("strong", { text: O.platform(item.platform) }), h("span", { text: str(item.account) }),
                h("span", { class: "oa-pill", "data-state": str(item.status), text: label(item.status) }),
                item.note ? h("p", { class: "oa-note", text: str(item.note) }) : null]);
            })),
          pubs.state === "ready" && pubs.skipped > 0 && items.length ? h("p", { text: "Some publication previews could not be read." }) : null
        ])
      ])
    ]);
  }
  function taskActivity(data) {
    return h("section", { class: "oa-progress" }, [
      progressHeader(),
      problem(),
      h("div", { class: "oa-task-detail oa-task-detail-alone" }, taskDetail(data))
    ]);
  }

  O.start("progress", function (view) {
    var data = view.data;
    if (O.isObject(data) && data.board && data.schedule) return progress(data);
    if (O.isObject(data) && Array.isArray(data.events) && Array.isArray(data.runs)) return taskActivity(data);
    return h("p", { class: "oa-muted", text: "No progress to show." });
  });
})();
`,
  css: `
#app { gap: 0; }
body { color: #14232e; line-height: normal; }
.oa-icon { display: block; flex: none; }
.oa-muted { color: #6b7680; font-size: 13px; }
.oa-problem { margin: 0; color: #a33a1a; font-size: 13.5px; font-weight: 700; line-height: 1.45; }
.oa-spin { display: inline-flex; animation: oa-spin 1s linear infinite; }
.oa-still { display: inline-flex; }
@keyframes oa-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .oa-spin { animation: none !important; } }

/* ── Progress: summary first, then tasks, schedules and publications (campaign-pages.css) ── */
.oa-progress { display: grid; gap: 14px; min-width: 0; color: #000; font-size: 14px; }
.oa-progress-header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px 16px; }
.oa-progress-header h2 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.015em; }
.oa-live { display: inline-flex; align-items: center; gap: 7px; margin: 2px 0 0; color: #48525c; font-size: 13px; }
.oa-live > span { width: 7px; height: 7px; border-radius: 50%; background: #006f2c; }
.oa-live[data-error] > span { background: #7a5904; }
.oa-progress .oa-cushion {
  display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 6px; height: 34px; padding: 0 12px; border: 0; border-radius: 8px;
  background: #f4f2ee; box-shadow: inset 0 0 0 1px rgba(20, 35, 46, 0.05); color: #14232e; cursor: pointer; font: inherit; font-size: 14px; font-weight: 500;
  line-height: 18px; white-space: nowrap; transition: background-color 0.15s ease;
}
.oa-progress .oa-cushion:hover:not(:disabled) { background: #ece9e4; }
.oa-progress .oa-cushion:disabled { cursor: not-allowed; opacity: 0.6; }
.oa-progress .oa-cushion.oa-navy { height: 40px; padding: 0 16px; border-radius: 13px; background: #000; color: #fff;
  box-shadow: inset 2px 0 6px #8a847e40, inset 0 -3px 5px #00000073, inset 0 2px 3px #ffffff47; }
.oa-progress .oa-cushion.oa-navy:hover:not(:disabled) { background: #262422; }
.oa-progress .oa-more { justify-self: start; }
.oa-alert {
  display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 14px 16px; border-radius: 20px; background: linear-gradient(180deg, #ffd6c6 0%, #ffb59a 55%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65), inset 0 -2px 0 rgba(10, 37, 48, 0.06), 0 6px 12px -8px rgba(214, 110, 74, 0.38), 0 1px 2px rgba(214, 110, 74, 0.38);
}
.oa-alert img { flex: none; width: auto; height: 44px; }
.oa-alert > div { display: flex; flex: 1 1 260px; flex-direction: column; gap: 2px; min-width: 0; }
.oa-alert strong { font-size: 17px; font-weight: 600; }
.oa-alert span { color: #6a3320; font-size: 14px; line-height: normal; }
.oa-summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.oa-progress .oa-summary button {
  display: grid; gap: 4px; min-width: 0; padding: 12px 14px; border: 1px solid #e0e0e0; border-radius: 10px; background: #fff; color: #000;
  font: inherit; text-align: start; cursor: pointer; transition: border-color 0.15s, background 0.15s;
}
.oa-progress .oa-summary button:hover:not(:disabled) { border-color: #276392; background: #fff; }
.oa-progress .oa-summary button:disabled { cursor: default; opacity: 0.6; }
.oa-progress .oa-summary button[aria-pressed="true"] { border-color: #276392; box-shadow: inset 0 0 0 1px #276392; }
.oa-summary-label { color: #48525c; font-size: 13px; font-weight: 550; }
.oa-summary-count { font-size: 25.6px; font-weight: 650; line-height: 1.1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.oa-summary [data-group="running"]:not(:disabled) .oa-summary-count { color: #006f2c; }
.oa-summary [data-group="attention"]:not(:disabled) .oa-summary-count { color: #7a5904; }
.oa-tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.oa-tools > p { margin: 0; color: #48525c; font-size: 14px; }
.oa-progress .oa-link-button { padding: 0; border: 0; border-radius: 0; background: none; color: #276392; font: inherit; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.oa-progress .oa-link-button:hover:not(:disabled) { background: none; }
.oa-tasks { margin: 0; padding: 0; overflow: hidden; list-style: none; border: 1px solid #e0e0e0; border-radius: 10px; background: #fff; }
.oa-tasks > li { border-bottom: 1px solid #e0e0e0; }
.oa-tasks > li:last-child { border-bottom: 0; }
.oa-tasks > li[data-open] { background: #edeeef; }
.oa-progress .oa-task {
  display: grid; grid-template-columns: 10px minmax(0, 1fr) auto 16px; align-items: start; gap: 2px 10px; width: 100%; padding: 12px 14px;
  border: 0; border-radius: 0; background: transparent; color: #000; font: inherit; line-height: 18px; text-align: left; cursor: pointer;
}
.oa-progress .oa-task:hover:not(:disabled) { background: #f6f7f7; }
.oa-progress .oa-tasks > li[data-open] .oa-task:hover { background: transparent; }
.oa-progress .oa-task:disabled { opacity: 1; cursor: default; }
.oa-task-title { min-width: 0; font-weight: 650; overflow-wrap: anywhere; }
.oa-task-meta { grid-column: 2 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; color: #48525c; font-size: 13px; }
.oa-chevron { margin-top: 1px; color: #48525c; }
.oa-task[aria-expanded="true"] .oa-chevron { transform: rotate(180deg); }
.oa-task-dot { width: 9px; height: 9px; margin-top: 5px; border-radius: 50%; background: #7c8590; }
.oa-task-dot[data-group="attention"] { background: #7a5904; }
.oa-task-dot[data-group="running"], .oa-task-dot[data-group="done"] { background: #006f2c; }
.oa-state { color: #48525c; font-size: 13px; font-weight: 600; white-space: nowrap; }
.oa-state[data-state="running"], .oa-state[data-state="done"], .oa-state[data-state="published"] { color: #276392; }
.oa-state[data-state="blocked"], .oa-state[data-state="failed"], .oa-state[data-state="pending_approval"], .oa-warning { color: #7a5904; }
.oa-preview, .oa-warning { margin: 0 4px 10px; font-size: 14px; white-space: pre-wrap; }
.oa-preview { color: #48525c; }
.oa-tasks .oa-preview, .oa-tasks .oa-warning { margin: -4px 14px 12px 34px; overflow-wrap: anywhere; }
.oa-task-detail { display: grid; gap: 12px; margin: 0 14px 14px 34px; padding: 14px; min-width: 0; border-radius: 6px; background: #f6f7f7; }
.oa-task-detail-alone { margin: 0; padding: 0; background: none; }
.oa-task-detail h4 { margin: 0 0 2px; font-size: 14px; }
.oa-task-detail p { margin: 0; }
.oa-task-detail .oa-warning { margin: 0; }
.oa-task-detail .oa-list > li > p { margin-top: 3px; }
.oa-text { max-width: 72ch; white-space: pre-wrap; overflow-wrap: anywhere; }
.oa-progress-empty { margin: 0; padding: 4px 0; color: #48525c; }
.oa-empty-state { display: flex; align-items: center; padding: 18px; border: 1px dashed #c4c8cc; border-radius: 10px; color: #48525c; }
.oa-empty-state p { margin: 0; }
.oa-empty-state strong { color: #000; }
.oa-panels { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: 14px; margin-top: 6px; }
.oa-panel { display: grid; align-content: start; gap: 8px; min-width: 0; padding: 16px; border: 1px solid #e0e0e0; border-radius: 10px; background: #fff; }
.oa-panel > header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.oa-panel h3 { margin: 0; font-size: 16px; font-weight: 650; }
.oa-panel p { margin: 0; color: #48525c; font-size: 14px; }
.oa-panel-empty { padding: 6px 0; }
.oa-progress .oa-panel-link { padding: 0; border: 0; border-radius: 0; background: none; color: #276392; cursor: pointer; font: inherit; font-size: 13px; font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }
.oa-progress .oa-panel-link:hover:not(:disabled) { background: none; }
.oa-next { padding: 2px 9px; border-radius: 999px; background: #e6f4f8; color: #276392; font-size: 12px; font-weight: 600; }
.oa-next time { color: inherit; }
.oa-list { margin: 0; padding: 0; list-style: none; }
.oa-list > li { padding: 6px 0; }
.oa-panel .oa-list > li { padding: 9px 0; }
.oa-panel .oa-list > li:last-child { padding-bottom: 0; }
.oa-list > li + li { border-top: 1px solid #e0e0e0; }
.oa-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; font-size: 14px; }
.oa-row span, .oa-row time { color: #48525c; }
.oa-row .oa-state[data-state="published"] { color: #276392; }
.oa-row .oa-state[data-state="failed"], .oa-row .oa-state[data-state="pending_approval"] { color: #7a5904; }
.oa-job { display: grid; grid-template-columns: minmax(0, 1fr); align-items: center; gap: 3px 10px; }
.oa-job-title, .oa-job-times { min-width: 0; overflow-wrap: anywhere; }
.oa-job-times { font-size: 13px; }
.oa-job .oa-state { white-space: normal; }
.oa-row .oa-pill { margin-inline-start: auto; padding: 1px 8px; border-radius: 999px; background: #f6f7f7; color: #48525c; font-size: 12px; font-weight: 600; }
.oa-row .oa-pill[data-state="published"], .oa-row .oa-pill[data-state="queued"], .oa-row .oa-pill[data-state="approved"] { color: #006f2c; background: #e3f4ea; }
.oa-row .oa-pill[data-state="failed"], .oa-row .oa-pill[data-state="pending_approval"], .oa-row .oa-pill[data-state="rejected"] { color: #7a5904; background: #f3edde; }
.oa-row .oa-note { flex-basis: 100%; color: #0a2530; font-size: 13px; }
@media (max-width: 560px) {
  .oa-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .oa-progress .oa-task { grid-template-columns: 10px minmax(0, 1fr) 16px; gap: 3px 8px; }
  .oa-task .oa-state { grid-row: 2; grid-column: 2; }
  .oa-chevron { grid-row: 1; grid-column: 3; }
  .oa-tasks .oa-preview, .oa-tasks .oa-warning { margin-left: 32px; }
  .oa-task-detail:not(.oa-task-detail-alone) { margin-left: 14px; }
  .oa-task-detail .oa-warning { margin: 0; }
}
`,
};
