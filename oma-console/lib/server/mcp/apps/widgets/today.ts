/**
 * `read_today`: what waits for the owner, what went out and what goes out next, on one short card. A draft that a plain
 * yes sends is approved in place (`approve_publication`), and a waiting task is answered with one of its options
 * (`answer_blocked_task`). Everything else opens its Console page, where the whole review is. Each part starts with its
 * first three, and a button shows the rest in place.
 *
 * The look is Approvals' cards (approvals.css), as the publication widget draws them.
 */

import type { WidgetSource } from "./types";

export const todayWidget: WidgetSource = {
  title: "OMA today",
  description: "What needs you today: drafts to approve, questions to answer, and what went out and goes out next.",
  css: `
body { color: #14232e; line-height: normal; }
#app { gap: 0; }
.td { display: grid; gap: 22px; min-width: 0; }
.td button { font-family: inherit; line-height: normal; }
.td-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.td-head h1 { color: #1f1f1f; font-size: 22px; font-weight: 500; letter-spacing: -0.015em; }
.td-head p { margin-top: 4px; color: #6e6e74; font-size: 15px; line-height: 20px; }
.td-problem { color: #a33a1a; font-size: 13.5px; font-weight: 700; line-height: 1.45; }
.td section { display: grid; gap: 8px; min-width: 0; }
.td h2 { color: #14232e; font-size: 14px; font-weight: 600; }
.td h2 span { margin-left: 4px; color: #6e6e74; font-weight: 500; }
.td-rows { margin: 0; padding: 0; overflow: hidden; border: 1px solid #e3e2de; border-radius: 14px; list-style: none; }
.td-rows > li { display: grid; gap: 7px; padding: 12px 14px; }
.td-rows > li + li { border-top: 1px solid #eeede9; }
.td-title { color: #14232e; font-size: 14px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.td-meta { color: #6b7680; font-size: 12px; font-weight: 500; }
.td-text { display: -webkit-box; overflow: hidden; color: #3e4d53; font-size: 13.5px; line-height: 1.5; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.td-ask { color: #3e4d53; font-size: 13.5px; line-height: 1.5; overflow-wrap: anywhere; }
.td-ask button { display: inline; padding: 0; border: 0; background: none; color: #0a6e7e; font-size: inherit; font-weight: 600; text-align: left; }
.td-ask button:hover:not(:disabled) { background: none; text-decoration: underline; }
.td-note { padding: 8px 10px; border-radius: 8px; background: #fff6d8; color: #5a4508; font-size: 12.5px; font-weight: 600; line-height: 1.4; }
.td-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.td-foot > span { flex: 1 0 auto; color: #6b7680; font-size: 12px; font-weight: 500; }
.td-foot > span[data-late] { color: #c4272d; }
.td-soft, .td-ink { padding: 6px 12px; border: 0; border-radius: 999px; font-size: 12px; font-weight: 600; }
.td-soft { background: #f7f5f1; color: #14232e; }
.td-soft:hover:not(:disabled) { background: #efece6; }
.td-ink, .td-ink:hover:not(:disabled) { background: linear-gradient(180deg, rgb(69, 66, 63) 0%, rgb(38, 36, 34) 55%, rgb(21, 20, 19) 100%); color: #fff; }
.td-ink:hover:not(:disabled) { filter: brightness(1.15); }
.td-answers { display: flex; flex-wrap: wrap; gap: 6px; }
.td-done { color: #2e7a4d; font-size: 13px; font-weight: 600; }
.td-error { color: #a33a1a; font-size: 13px; font-weight: 600; }
.td-more { color: #6b7680; font-size: 12.5px; }
.td-all { justify-self: start; }
.td-lines > li { display: grid; grid-template-columns: 74px minmax(0, 1fr) auto; align-items: baseline; gap: 10px; padding: 9px 14px; font-size: 13px; }
.td-lines time { color: #6b7680; font-variant-numeric: tabular-nums; }
.td-lines .td-title { font-size: 13px; font-weight: 500; }
.td-lines .td-title button { text-align: left; }
.td-lines .td-meta { white-space: nowrap; }
.td-empty { padding: 28px 16px; border-radius: 14px; background: #f3f7f8; color: #46606a; font-size: 14px; text-align: center; }
@media (max-width: 460px) {
  .td-lines > li { grid-template-columns: 74px minmax(0, 1fr); }
  .td-lines .td-meta { grid-column: 2; }
}
`,
  script: String.raw`
(function () {
  var O = window.OMA, h = O.h, str = O.str, list = O.list;
  var FIRST = 3, said = {}, all = {}, problem = "";

  function count(value) { return O.num(value) || 0; }
  function web(url) { return /^https?:/.test(str(url)) ? str(url) : O.consoleLink(url); }
  function openButton(url, label, cls) {
    var link = web(url);
    return link ? h("button", { type: "button", class: cls || "td-soft", opens: link, text: label }) : null;
  }
  function meta(parts) { return h("p", { class: "td-meta", text: parts.map(str).filter(Boolean).join(" · ") }); }
  function late(when) { return /^(Was due|Its thread)/.test(str(when)) ? "" : null; }

  /** Send the owner's yes or answer. The row keeps what happened, since the card shows the read it was made from. */
  function send(key, name, tool, args, done) {
    said[key] = null;
    O.render();
    O.hold(key + "#" + name, O.callTool(tool, args).then(function (answer) {
      said[key] = { text: answer.data && answer.data.message ? str(answer.data.message) : done };
      O.render();
    },
      function (error) { said[key] = { text: error.message, error: true }; O.render(); }));
  }
  function outcome(key) {
    var message = said[key];
    return message ? h("p", { class: message.error ? "td-error" : "td-done", role: message.error ? "alert" : "status", text: message.text }) : null;
  }
  function settled(key) { return Boolean(said[key] && !said[key].error); }

  function draft(item) {
    var ids = O.isObject(item.ids) ? item.ids : {};
    var key = "draft/" + str(ids.publication_id);
    return h("li", {}, [
      h("p", { class: "td-title", text: str(item.title) }),
      meta([item.platform, item.kind, item.campaign]),
      item.text ? h("p", { class: "td-text", text: str(item.text) }) : null,
      item.note && !settled(key) ? h("p", { class: "td-note", text: str(item.note) }) : null,
      settled(key) ? null : h("div", { class: "td-foot" }, [
        h("span", { "data-late": late(item.when), text: str(item.when) }),
        openButton(item.link, "Open", item.canApprove ? "td-soft" : "td-ink"),
        item.canApprove ? h("button", { type: "button", class: "td-ink oma-write", busy: key + "#yes", text: "Approve", onClick: function () {
          send(key, "yes", "approve_publication", ids, "Approved.");
        } }) : null
      ]),
      outcome(key)
    ]);
  }

  /** The agent's words, with each Markdown link as a link and other marks gone. */
  function words(text) {
    var out = [], rest = str(text), link;
    function plain(part) { return part.replace(/\*\*|__/g, ""); }
    while ((link = /\[([^\]]+)\]\((https?:[^)\s]+)\)/.exec(rest))) {
      out.push(plain(rest.slice(0, link.index)), h("button", { type: "button", opens: link[2], text: plain(link[1]) }));
      rest = rest.slice(link.index + link[0].length);
    }
    return out.concat(plain(rest));
  }
  function need(item) {
    var ids = O.isObject(item.ids) ? item.ids : {};
    var key = "need/" + str(ids.publication_id || ids.board + "/" + ids.task_id);
    var answers = O.num(ids.block_event) === null ? [] : list(item.answers);
    return h("li", {}, [
      h("p", { class: "td-title", text: str(item.title) }),
      meta([item.campaign, item.when]),
      item.ask ? h("p", { class: "td-ask" }, words(item.ask)) : null,
      settled(key) ? null : h("div", { class: "td-answers" }, [
        answers.map(function (answer, index) {
          return h("button", { type: "button", class: "td-soft oma-write", busy: key + "#" + index, text: str(answer), onClick: function () {
            send(key, index, "answer_blocked_task", Object.assign({ option: index }, ids), "Sent: " + str(answer));
          } });
        }),
        openButton(item.link, answers.length ? "Open" : str(item.button) || "Open", answers.length ? "td-soft" : "td-ink")
      ]),
      outcome(key)
    ]);
  }
  function line(item) {
    var link = web(item.url);
    return h("li", {}, [
      h("time", { text: str(item.when) }),
      h("p", { class: "td-title" }, link ? h("button", { type: "button", class: "link", opens: link, text: str(item.title) }) : str(item.title)),
      h("span", { class: "td-meta", text: str(item.campaign) })
    ]);
  }

  function section(title, items, row, more, link, cls) {
    if (!items.length) return null;
    var hidden = all[title] ? 0 : Math.max(items.length - FIRST, 0);
    return h("section", {}, [
      h("h2", {}, [title, h("span", { text: String(items.length + more) })]),
      h("ul", { class: "td-rows" + (cls ? " " + cls : "") }, items.slice(0, items.length - hidden).map(row)),
      hidden ? h("button", { type: "button", class: "td-soft td-all", text: "Show " + hidden + " more", onClick: function () { all[title] = true; O.render(); } })
        : more ? h("p", { class: "td-more" }, [more + " more. ", openButton(link, "See all", "link")]) : null
    ]);
  }
  function refresh() {
    problem = "";
    O.hold("refresh", O.callTool("read_today", {}).then(function (answer) { said = {}; O.show(answer.result); },
      function (error) { problem = error.message; O.render(); }));
  }

  O.start("today", function (view) {
    var data = O.isObject(view.data) ? view.data : {};
    var more = O.isObject(data.more) ? data.more : {}, links = O.isObject(data.links) ? data.links : {};
    var sections = [
      section("For your yes", list(data.toApprove).filter(O.isObject), draft, count(more.toApprove), links.approvals),
      section("Needs you", list(data.needsYou).filter(O.isObject), need, count(more.needsYou), links.approvals),
      section("Goes out next", list(data.goesOut).filter(O.isObject), line, count(more.goesOut), links.calendar, "td-lines"),
      section("Went out", list(data.wentOut).filter(O.isObject), line, count(more.wentOut), links.calendar, "td-lines")
    ].filter(Boolean);
    var asked = count(data.agentsAsk);
    if (asked) {
      sections.unshift(h("section", {}, [h("h2", {}, ["Your agents ask", h("span", { text: String(asked) })]),
        h("div", { class: "td-foot" }, [openButton(links.approvals, "Answer in the Console", "td-ink")])]));
    }
    var problems = list(data.problems).concat(problem ? [problem] : []);
    return h("div", { class: "td" }, [
      h("header", { class: "td-head" }, [
        h("div", {}, [h("h1", { text: "Today" }), h("p", { text: str(data.line) })]),
        h("button", { type: "button", class: "td-soft", busy: "refresh", text: "Refresh", onClick: refresh })
      ]),
      problems.map(function (text) { return h("p", { class: "td-problem", role: "alert", text: str(text) }); }),
      sections.length ? sections : problems.length ? null : h("p", { class: "td-empty", text: "All caught up. New drafts and questions show up here." })
    ]);
  });
})();
`,
};
