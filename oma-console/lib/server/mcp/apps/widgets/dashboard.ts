/**
 * `show_dashboard`: the few charts an MCP client ordered for the owner's question, drawn as the Console's Results page
 * draws its cards and KPI strip (components/campaigns/results/workspace-analytics.css). Charts are inline SVG drawn from the result
 * itself. Other dates ask OMA for the same dashboard again, so the client's model isn't needed for them.
 */

import type { WidgetSource } from "./types";

export const dashboardWidget: WidgetSource = {
  title: "OMA dashboard",
  description: "A small dashboard of campaign results made for the owner's question.",
  script: String.raw`
(function () {
  var O = window.OMA, h = O.h, str = O.str, list = O.list, svg = O.svg;
  var problem = "";
  var RANGES = [["7d", "7 days"], ["28d", "28 days"], ["90d", "90 days"], ["all", "Since start"]];
  var LINES = ["#2e5262", "#e07a5f", "#4f9d69", "#8670e6"];
  var BARS = ["#7fb2ec", "#6dd5b5", "#f5ba69", "#f08578", "#b8d5f5"];

  // ---- Numbers, as the Results page writes them: a "ratio" of 0.08 is 8%, a "percent" of 8 too.
  function format(value, kind, short) {
    value = O.num(value);
    if (value === null) return "–";
    var options = { maximumFractionDigits: Math.abs(value) < 10 ? 2 : 1 };
    if (kind === "ratio" || kind === "percent") {
      options.style = "percent"; options.maximumFractionDigits = 1;
      if (kind === "percent") value = value / 100;
    } else if (kind === "duration") {
      return value < 60 ? Math.round(value) + " s" : Math.floor(value / 60) + " min " + Math.round(value % 60) + " s";
    } else if (short) options = { notation: "compact", maximumFractionDigits: 1 };
    try { return new Intl.NumberFormat(O.view.context.locale || undefined, options).format(value); } catch (e) { return String(value); }
  }
  /** The change since the value before, in the same words as the Results page. It has no color: more isn't always better. */
  function change(value, before) {
    value = O.num(value); before = O.num(before);
    if (value === null || !before) return "";
    var percent = (value - before) / Math.abs(before) * 100;
    if (Math.abs(percent) < 0.05) return "No change";
    return (percent > 0 ? "+" : "−") + format(Math.abs(percent), "percent");
  }

  // ---- Charts
  /** Round axis steps: 1, 2, 2.5 or 5 times a power of ten. */
  function ticks(min, max, count) {
    if (max === min) max = min + 1;
    var raw = (max - min) / count, power = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var step = [1, 2, 2.5, 5, 10].map(function (m) { return m * power; }).filter(function (s) { return s >= raw; })[0];
    var out = [];
    for (var v = Math.floor(min / step) * step; v <= max + step * 0.001; v += step) out.push(Math.round(v * 1e6) / 1e6);
    if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
    return out;
  }
  /** The chart's drawing width: a narrow page gets a narrower drawing, so its labels stay at their size. */
  function chartWidth() { return Math.max(260, Math.min(600, document.documentElement.clientWidth - 66)); }
  function shown(value) { return O.num(value) !== null; }
  function lineChart(chart) {
    var labels = list(chart.labels), series = list(chart.numbers).filter(function (item) { return list(item.values).filter(shown).length > 1; });
    if (!series.length) return null;
    var W = chartWidth(), H = 220, left = 46, right = 12, top = 10, bottom = 28, last = labels.length - 1;
    var all = [].concat.apply([], series.map(function (item) { return list(item.values).filter(shown); }));
    var axis = ticks(Math.min.apply(null, all.concat([0])), Math.max.apply(null, all), 4);
    var lo = axis[0], hi = axis[axis.length - 1];
    var x = function (i) { return left + (W - left - right) * i / last; };
    var y = function (v) { return top + (H - top - bottom) * (1 - (v - lo) / (hi - lo)); };
    // As many date labels as fit; the last one is always there, so the one just before it gives way.
    var every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((W - left - right) / 135))));
    return h("div", { class: "db-plot" }, [
      series.length > 1 ? h("ul", { class: "db-legend" }, series.map(function (item, n) {
        var dot = h("i", { "aria-hidden": "true" });
        dot.style.background = LINES[n];
        return h("li", {}, [dot, str(item.name)]);
      })) : null,
      svg("svg", { class: "db-chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": str(chart.title) }, [
        axis.map(function (t) { return svg("line", { class: "db-grid", x1: left, x2: W - right, y1: y(t), y2: y(t) }); }),
        axis.map(function (t) { return svg("text", { class: "db-tick", x: left - 10, y: y(t) + 4, "text-anchor": "end" }, [format(t, chart.format, true)]); }),
        labels.map(function (label, i) {
          if (i !== last && (i % every || last - i < every)) return null;
          // A period of several days is named by its last day, where its point is.
          var day = str(label).split(" · ")[0].split(" – ").pop();
          return svg("text", { class: "db-tick", x: x(i), y: H - 8, "text-anchor": i === 0 ? "start" : i === last ? "end" : "middle" }, [day]);
        }),
        series.map(function (item, n) {
          var points = list(item.values).map(function (v, i) { return shown(v) ? [x(i), y(v), v, i] : null; }).filter(Boolean);
          return svg("g", {}, [
            svg("path", { class: "db-line", stroke: LINES[n], d: points.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ") }),
            points.map(function (p) {
              return svg("circle", { class: "db-hit", cx: p[0], cy: p[1], r: 8 },
                [svg("title", {}, [str(item.name) + ", " + str(labels[p[3]]) + ": " + format(p[2], chart.format)])]);
            })
          ]);
        })
      ])
    ]);
  }
  /** Bars, longest first, so the answer to "which one?" is on top. A number with nothing saved says so. */
  function barChart(chart) {
    var data = list(chart.numbers).slice().sort(function (a, b) { return (shown(b.value) ? b.value : -Infinity) - (shown(a.value) ? a.value : -Infinity); });
    if (!data.some(function (item) { return shown(item.value); })) return null;
    var most = Math.max.apply(null, data.map(function (item) { return Math.abs(O.num(item.value) || 0); }).concat([0])) || 1;
    return h("ul", { class: "db-bars" }, data.map(function (item, n) {
      var bar = h("i", { "aria-hidden": "true" });
      bar.style.width = Math.abs(O.num(item.value) || 0) / most * 100 + "%";
      bar.style.background = BARS[n % BARS.length];
      return h("li", { title: str(item.about) || null }, [h("span", { text: str(item.name) }), h("div", { class: "db-bar" }, O.num(item.value) ? bar : null),
        shown(item.value) ? h("b", { text: format(item.value, item.format) }) : h("em", { text: "No data yet" })]);
    }));
  }
  function tiles(numbers) {
    return h("div", { class: "db-tiles" }, numbers.map(function (item) {
      var moved = change(item.value, item.before);
      return h("div", { class: "db-tile", title: str(item.about) || null }, [
        h("p", { class: "db-name", text: str(item.name) }),
        h("p", { class: "db-value" }, shown(item.value) ? h("b", { text: format(item.value, item.format) }) : h("em", { text: "No data yet" })),
        moved ? h("p", { class: "db-change", text: moved + " · before " + format(item.before, item.format) }) : null,
        shown(item.value) && item.note ? h("p", { class: "db-note", text: str(item.note) }) : null
      ]);
    }));
  }
  function card(chart) {
    var numbers = list(chart.numbers).filter(O.isObject), body, note = str(chart.note);
    if (chart.kind === "line") body = lineChart(chart);
    else if (chart.kind === "bars") body = barChart(chart);
    // A line needs two saved days; until then the newest value says more than an empty chart.
    if (!body) { body = tiles(numbers); note = chart.kind === "line" ? "Not enough saved days for a line yet." : ""; }
    return h("section", { class: "db-card" }, [h("h2", { text: str(chart.title) }), note ? h("p", { class: "db-note", text: note }) : null, body]);
  }

  function load(range) {
    problem = "";
    O.hold("range#" + range, O.callTool("show_dashboard", Object.assign({}, O.view.input, { dateRange: range })).then(function (answer) { O.show(answer.result); },
      function (error) { problem = error.message; O.render(); }));
  }
  O.start("dashboard", function (view) {
    var data = O.isObject(view.data) ? view.data : {};
    var charts = list(data.charts).filter(O.isObject), updated = O.dateTime(data.updatedAt), ordered = O.isObject(view.input) && list(view.input.charts).length;
    if (!charts.length) return h("p", { class: "db-note", text: "Nothing to show." });
    return h("div", { class: "db" }, [
      h("header", {}, [
        h("h1", { text: str(data.title) }),
        ordered ? h("div", { class: "db-ranges", role: "group", "aria-label": "Dates" }, RANGES.map(function (range) {
          return h("button", { type: "button", "aria-pressed": data.dateRange === range[0] ? "true" : "false", busy: "range#" + range[0], text: range[1],
            onClick: function () { load(range[0]); } });
        })) : null
      ]),
      problem ? h("p", { class: "db-problem", role: "alert", text: problem }) : null,
      charts.map(card),
      h("footer", {}, [
        updated ? h("span", { text: "Numbers saved " + updated }) : h("span", { text: "OMA has saved no numbers here yet" }),
        list(data.campaigns).filter(O.isObject).map(function (campaign) {
          return /^https?:/.test(str(campaign.link)) ? h("button", { type: "button", class: "link", opens: campaign.link, text: str(campaign.name) }) : null;
        })
      ])
    ]);
  });
})();
`,
  css: `
body { color: #14232e; line-height: normal; }
#app { gap: 0; }
.db { display: grid; gap: 14px; min-width: 0; }
.db header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
.db h1 { color: #14232e; font-size: 20px; font-weight: 600; line-height: 1.25; }
.db h2 { color: #14232e; font-size: 15px; font-weight: 600; line-height: 1.3; }
.db-ranges { display: flex; gap: 2px; padding: 3px; border-radius: 10px; background: #f4f2ee; }
.db-ranges button { padding: 5px 10px; border: 0; border-radius: 8px; background: none; color: #56656b; font-size: 12.5px; font-weight: 500; white-space: nowrap; }
.db-ranges button:hover:not(:disabled) { background: #ebe7e0; }
.db-ranges button[aria-pressed="true"] { background: #fff; box-shadow: 0 1px 2px rgba(10, 37, 48, 0.16); color: #14232e; font-weight: 600; }
.db-card { display: grid; gap: 12px; min-width: 0; padding: 18px 20px; border: 1px solid #e0e0e0; border-radius: 12px; }
.db-card h2 + .db-note { margin-top: -8px; }
.db-note { color: #6b7680; font-size: 12px; line-height: 1.4; }
.db-problem { color: #a33a1a; font-size: 13.5px; font-weight: 700; }
.db em { color: #6b7680; font-size: 13px; font-style: normal; }
.db-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 18px 16px; }
.db-tile { display: grid; align-content: start; gap: 3px; min-width: 0; }
.db-name { color: #3e4d53; font-size: 13px; font-weight: 500; line-height: 1.35; }
.db-value b { font-size: 24px; font-weight: 700; line-height: 1.25; font-variant-numeric: tabular-nums; }
.db-change { color: #3e4d53; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
.db-plot { display: grid; gap: 8px; min-width: 0; }
.db-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; padding: 0; color: #3e4d53; font-size: 12.5px; list-style: none; }
.db-legend li { display: inline-flex; align-items: center; gap: 6px; }
.db-legend i { width: 10px; height: 10px; border-radius: 3px; }
.db-chart { display: block; width: 100%; height: auto; overflow: visible; }
.db-tick { fill: #6b7680; font-family: var(--font-sans); font-size: 12px; }
.db-grid { stroke: #ece9e4; stroke-dasharray: 3 4; }
.db-line { fill: none; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.db-hit { fill: transparent; }
.db-hit:hover { fill: #2e5262; fill-opacity: .15; }
.db-bars { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
.db-bars li { display: grid; grid-template-columns: minmax(90px, 34%) minmax(0, 1fr) auto; align-items: center; gap: 10px; font-size: 13px; }
.db-bars span { color: #3e4d53; overflow-wrap: anywhere; }
.db-bars b { font-weight: 600; font-variant-numeric: tabular-nums; }
.db-bar { height: 20px; }
.db-bar i { display: block; min-width: 2px; height: 100%; border-radius: 4px; }
.db footer { display: flex; flex-wrap: wrap; gap: 4px 12px; color: #6b7680; font-size: 12px; }
.db footer button { font-size: 12px; }
`,
};
