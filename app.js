"use strict";

const DATA_URL = "data/latest.json";
const SUPPORTED_SCHEMA_VERSION = "public-daily-snapshot-v2";
const VIEWS = ["today", "trades", "account", "reflections", "about"];
const STALE_DAYS = 4;
const ACTIONS = { BUY: "買進", SELL: "賣出", HOLD: "觀望" };
const OUTLOOK = { bullish: "偏多", neutral: "中性", defensive: "防禦" };
const DAY_MS = 24 * 60 * 60 * 1000;

let current = null;

/* ---------- 共用工具：一律以文字節點寫入，不解析資料內的標記 ---------- */

function byId(id) {
  return document.getElementById(id);
}

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

function fill(id, ...children) {
  byId(id).replaceChildren(...children.filter((child) => child !== null && child !== undefined));
}

function money(value) {
  return `NT$${Math.abs(value).toLocaleString("en-US")}`;
}

function signedMoney(value) {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${money(value)}`;
}

function percent(value, digits = 2) {
  const text = `${Math.abs(value * 100).toFixed(digits)}%`;
  if (Number(Math.abs(value * 100).toFixed(digits)) === 0) return text;
  return `${value > 0 ? "+" : "−"}${text}`;
}

function tone(value) {
  return value > 0 ? "positive" : value < 0 ? "negative" : "";
}

function taipeiTime(value) {
  return new Intl.DateTimeFormat("zh-TW", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Taipei",
  }).format(new Date(value));
}

function securityLabel(item) {
  const label = typeof item?.security_label === "string" ? item.security_label.trim() : "";
  return label || item?.symbol || "—";
}

function bullets(items, empty) {
  if (!items.length) return el("p", "", empty);
  return el("ul", "", ...items.map((item) => el("li", "", item)));
}

function definition(label, value) {
  return el("div", "", el("dt", "", label), el("dd", "", value));
}

function card(title, value, note, valueClass) {
  return el(
    "article", "card",
    el("h2", "", title),
    el("p", `metric ${valueClass || ""}`.trim(), value),
    el("p", "", note),
  );
}

function disclosure(title, note, ...children) {
  return el(
    "details", "dashboard-disclosure",
    el("summary", "", title, note ? el("span", "", note) : null),
    ...children,
  );
}

function empty(text) {
  return el("p", "empty-state", text);
}

function table(columns, rows, className) {
  const head = el("tr", "");
  for (const [name, numeric] of columns) {
    const cell = el("th", numeric ? "number" : "", name);
    cell.scope = "col";
    head.append(cell);
  }
  const body = rows.map((row) =>
    el("tr", "", ...row.map((value, index) => {
      const [name, numeric] = columns[index];
      const cell = value instanceof HTMLTableCellElement ? value : el("td", numeric ? "number" : "", value);
      cell.dataset.label = name;
      return cell;
    })));
  return el("div", "table-scroll", el("table", className, el("thead", "", head), el("tbody", "", ...body)));
}

/* ---------- 今日結果 ---------- */

function metricBlock(label, value, note) {
  return el("div", "return-metric", el("span", "metric-label", label), el("strong", "", value), el("small", "", note));
}

function renderPerformance(account) {
  byId("performance-date").textContent = account ? account.as_of : "";
  byId("performance-date").hidden = !account;
  if (!account) {
    fill("performance", el("p", "focus-empty", "目前沒有可公開的帳戶結果。帳務待查時會先停止公開數字，不用舊數字代替。"));
    return;
  }
  const parts = [["現金", account.cash], ["持股市值", account.holdings_value]];
  if (account.payable) parts.push(["已成交、尚未扣款", account.payable]);
  if (account.receivable) parts.push(["已賣出、尚未入帳", account.receivable]);
  fill(
    "performance",
    el(
      "div", "performance-main",
      el("div", "", el("span", "metric-label", "目前總資產（模擬）"),
        el("strong", "principal-value", money(account.nav)),
        el("small", "", `本金 ${money(account.initial_capital)}`)),
      el("div", "metric-pair",
        metricBlock("累計報酬", percent(account.total_return), "AI 模擬帳戶"),
        metricBlock("同期大盤", percent(account.index_return), "加權報酬指數")),
    ),
    el("div", "account-breakdown", ...parts.map(([label, value]) =>
      el("span", "", label, el("strong", "", money(value))))),
  );
}

function actionEntry(action) {
  const held = action.action === "HOLD";
  return el(
    "div", "",
    el("strong", "", securityLabel(action)),
    held ? null : el("span", `trade-side trade-side--${action.action.toLowerCase()}`, ACTIONS[action.action]),
    held ? null : el("span", "", `${action.target_lots} 張`),
    el("span", "", `信心 ${Math.round(action.confidence * 100)}%`),
    el("p", "", action.thesis),
  );
}

function renderDecision(snapshot) {
  byId("decision-date").textContent = snapshot.market_date;
  if (snapshot.run_status !== "COMPLETED") {
    const review = snapshot.reason_code === "ACCOUNT_RESULTS_REVIEW_REQUIRED";
    fill(
      "decision",
      el("h3", "decision-headline", review ? "帳務待查，暫停公開結果" : "這一天沒有完成分析"),
      el("p", "report-copy", snapshot.status_message),
    );
    return;
  }
  const { actions, portfolio_summary: summary, portfolio_view: outlook } = snapshot.decision;
  const holds = actions.filter((action) => action.action === "HOLD");
  const trades = actions.filter((action) => action.action !== "HOLD");
  const count = (kind) => actions.filter((action) => action.action === kind).length;
  const headline = trades.length ? `AI 提出 ${trades.length} 筆買賣決定` : "AI 這次全數觀望";
  fill(
    "decision",
    el("h3", "decision-headline", actions.length ? headline : "AI 完成分析，沒有提出個別行動"),
    el("p", "report-copy", summary),
    el("div", "decision-counts", ...["BUY", "SELL", "HOLD"].map((kind) =>
      el("span", "", ACTIONS[kind], el("strong", "", String(count(kind))))),
      el("span", "", "整體看法", el("strong", "", OUTLOOK[outlook] || "—"))),
    trades.length ? el("div", "action-list", ...trades.map(actionEntry)) : null,
    trades.length ? el("p", "micro-note", "這是決定，還不是成交；結果看「買賣紀錄」。") : null,
    holds.length
      ? disclosure(`查看 ${holds.length} 檔觀望的理由`, "", el("div", "action-list", ...holds.map(actionEntry)))
      : null,
  );
}

function renderWatch(snapshot) {
  const items = snapshot.watch_candidates;
  if (!items.length) {
    fill("watch", el("p", "focus-empty", "這次沒有優先觀望名單，也不以成交值排名代替。"));
    return;
  }
  fill("watch", el("ol", "focus-watch-list", ...items.map((item) =>
    el("li", "", el("span", "watch-rank", String(item.rank)),
      el("div", "", el("h3", "", securityLabel(item)), el("p", "", item.observation_reason),
        el("div", "watch-condition", el("strong", "", "買進前仍缺"),
          ...(item.missing_buy_conditions.length ? item.missing_buy_conditions : ["未提供具體條件"])
            .map((text) => el("span", "", text))))))));
}

function renderAnalysis(analysis) {
  if (!analysis) {
    fill("analysis");
    return;
  }
  const block = (title, text) => el("div", "", el("h3", "", title), el("p", "", text));
  fill(
    "analysis",
    disclosure("AI 的完整分析", "市場、持股、財務、風險與下一步",
      el("div", "analysis-grid",
        block("市場", analysis.market), block("持股與資金", analysis.portfolio),
        block("財務", analysis.financial), block("風險", analysis.risk),
        block("下一個交易日", analysis.next_session_plan),
        el("div", "", el("h3", "", "還缺的資料"), bullets(analysis.data_gaps, "這次沒有另外標示的缺口。")))),
  );
}

function renderSidebar(snapshot) {
  const latest = ["週反思", "月反思"].map((title) =>
    [title, snapshot.reflections.find((item) => item.title === title)]);
  fill("reflection-digest", ...latest.map(([title, item]) =>
    el("div", "reflection-digest", el("strong", "", title),
      item ? el("small", "", `截至 ${item.period_end}`) : null,
      el("p", "", item ? reflectionVerdict(item) : "目前沒有可公開的紀錄。"))));
  fill(
    "freshness",
    definition("最近的分析", snapshot.market_date),
    definition("帳戶結算", snapshot.account ? snapshot.account.as_of : "—"),
    definition("網頁更新", taipeiTime(snapshot.generated_at)),
  );
  byId("updated-at").textContent = `每個交易日深夜更新 · 上次 ${taipeiTime(snapshot.generated_at)}`;
}

/* ---------- 買賣紀錄 ---------- */

function tradeEntry(item, note, figures, extra) {
  return el(
    "article", "trade-entry",
    el("div", "trade-heading",
      el("span", `trade-side trade-side--${item.side.toLowerCase()}`, ACTIONS[item.side]),
      el("h3", "", securityLabel(item)), el("span", "trade-quantity", item.quantity),
      el("span", "trade-note", note)),
    figures ? el("dl", "trade-figures", ...figures) : null,
    extra || null,
    el("p", "trade-reason",
      el("strong", "", item.confidence_pct ? `AI 當時的理由（信心 ${item.confidence_pct}）` : "AI 當時的理由"),
      item.thesis || "沒有保存理由"),
    item.invalidation_conditions.length || item.risk_flags.length
      ? el("details", "inline-disclosure trade-detail", el("summary", "", "什麼情況代表看錯了、有哪些風險"),
        el("h4", "", "看錯的情況"), bullets(item.invalidation_conditions, "沒有記錄"),
        el("h4", "", "風險"), bullets(item.risk_flags, "沒有記錄"))
      : null,
  );
}

function filledEntry(item) {
  const figures = [
    definition("成交價", item.price),
    definition("成交金額", money(item.gross_amount)),
    definition("手續費與稅", money(item.fee + item.tax)),
    definition(item.side === "BUY" ? "實際付出" : "實際收回", money(item.net_amount)),
  ];
  if (item.side === "SELL") {
    const known = item.realized !== null;
    figures.push(definition("這筆損益", el("span", known ? tone(item.realized) : "",
      known ? `${signedMoney(item.realized)}${item.realized_pct ? `（${item.realized_pct.replace("-", "−")}）` : ""}` : "尚無紀錄")));
  }
  figures.push(definition("決定日期", item.decision_date), definition("交割日", item.settlement_date));
  return tradeEntry(item, `${item.trade_date} 成交`, figures);
}

function pendingEntry(item) {
  const figures = [
    definition("決定日期", item.decision_date),
    definition("當天收盤價", item.estimated_price || "—"),
  ];
  if (item.reserved_amount) figures.push(definition("先保留的資金", money(item.reserved_amount)));
  return tradeEntry(item, "等待下一個交易日的開盤價", figures);
}

function unfilledEntry(item) {
  return tradeEntry(item, `${item.decision_date} 決定`, null,
    el("p", "trade-reason", el("strong", "", "沒有成交的原因"), item.unfilled_reason || "沒有記錄"));
}

function panel(eyebrow, title, badge, ...children) {
  return el("section", "data-panel",
    el("div", "section-heading",
      el("div", "", el("p", "eyebrow", eyebrow), el("h2", "", title)),
      badge ? el("span", "count-badge", badge) : null),
    ...children);
}

function renderTrades(trades) {
  if (!trades) {
    fill("trades", empty("目前沒有可公開的買賣紀錄。帳務待查時會先停止公開。"));
    return;
  }
  const total = trades.buy_count + trades.sell_count;
  const realized = trades.realized_total;
  const listed = (rows, count) => (rows.length < count ? `${count} 筆，列出最近 ${rows.length} 筆` : `${count} 筆`);
  fill(
    "trades",
    el("section", "cards",
      card("已實現損益", realized === null ? "—" : signedMoney(realized),
        realized === null ? (trades.sell_count ? "部分賣出尚無損益紀錄" : "還沒有賣出過") : "已賣出部位，扣除手續費與交易稅",
        realized === null ? "" : tone(realized)),
      card("成交次數", String(total), `買進 ${trades.buy_count} 次、賣出 ${trades.sell_count} 次`),
      card("等待成交", String(trades.pending.length),
        trades.pending.length ? "以指定交易日的開盤價判定" : "目前沒有等待中的委託"),
      card("累計費用", money(trades.costs_total), "手續費加交易稅")),
    trades.pending.length
      ? panel("AI 已決定，還沒有結果", "等待成交", `${trades.pending.length} 筆`, ...trades.pending.map(pendingEntry))
      : null,
    panel("由新到舊", "已成交", listed(trades.filled, total),
      ...(trades.filled.length ? trades.filled.map(filledEntry) : [empty("還沒有任何成交。")])),
    trades.unfilled.length
      ? disclosure("沒有成交的委託",
        `${listed(trades.unfilled, trades.unfilled_count)}，沒有買賣股票，也不計入損益`,
        ...trades.unfilled.map(unfilledEntry))
      : null,
  );
}

/* ---------- 持倉與績效 ---------- */

function tradedShares(quantity) {
  const match = /^([\d,]+) (張|股)$/.exec(quantity);
  return match ? Number(match[1].replaceAll(",", "")) * (match[2] === "張" ? 1000 : 1) : NaN;
}

// 用已公開的成交紀錄算出剩餘成本：買進實付金額，減掉已賣出部分的成本（實收金額減已實現損益）。
// 紀錄不完整，或股數對不上（例如配股、減資）時不顯示，不猜數字。
function remainingCost(item, account, trades) {
  if (!trades || trades.filled.length !== trades.buy_count + trades.sell_count || item.pending_shares) return null;
  let shares = 0;
  let cost = 0;
  for (const trade of trades.filled) {
    if (trade.symbol !== item.symbol || trade.trade_date > account.as_of) continue;
    const buy = trade.side === "BUY";
    if (!Number.isFinite(trade.net_amount) || (!buy && !Number.isFinite(trade.realized))) return null;
    shares += (buy ? 1 : -1) * tradedShares(trade.quantity);
    cost += buy ? trade.net_amount : trade.realized - trade.net_amount;
  }
  return shares === item.shares && cost > 0 ? cost : null;
}

function positionRow({ item, cost }) {
  const shares = el("td", "number", item.shares.toLocaleString("en-US"));
  if (item.pending_shares) shares.append(el("small", "", `另有待配發 ${item.pending_shares.toLocaleString("en-US")} 股`));
  const price = el("td", "number", item.close_price);
  if (item.price_date) price.append(el("small", "", `停牌中，沿用 ${item.price_date} 的價格`));
  const gain = el("td", "number", "—");
  if (cost) {
    const value = item.market_value - cost;
    gain.replaceChildren(el("strong", tone(value), signedMoney(value)), el("small", tone(value), percent(value / cost)));
  }
  return [el("strong", "", securityLabel(item)), shares, cost ? (cost / item.shares).toFixed(2) : "—",
    price, money(item.market_value), gain,
    item.weight === null ? "—" : `${(item.weight * 100).toFixed(2)}%`];
}

function holdingsNote(rows) {
  const known = rows.filter((row) => row.cost);
  if (!known.length) return null;
  const total = known.reduce((sum, row) => sum + row.item.market_value - row.cost, 0);
  const missing = rows.length - known.length;
  return el("p", "section-note",
    missing ? `不含成本無法核對的 ${missing} 檔，未實現損益合計 ` : "未實現損益合計 ",
    el("strong", tone(total), signedMoney(total)),
    "。均價已包含買進手續費；未實現損益還沒扣除將來賣出的手續費和交易稅。");
}

function renderAccount(account, trades) {
  if (!account) {
    fill("account", empty("目前沒有可公開的帳戶結果。帳務待查時會先停止公開數字。"));
    return;
  }
  const rows = account.positions.map((item) => ({ item, cost: remainingCost(item, account, trades) }));
  const holdings = rows.length
    ? table([["標的"], ["股數", true], ["均價", true], ["收盤價", true], ["市值", true], ["未實現損益", true], ["占總資產", true]],
      rows.map(positionRow), "holdings")
    : empty(account.positions_note || "目前沒有持股。");
  const days = [...account.history].reverse();
  const cashShare = 1 - account.holdings_value / account.nav;
  fill(
    "account",
    el("section", "cards",
      card("目前總資產", money(account.nav), `${account.as_of} 收盤`),
      card("累計報酬", percent(account.total_return), `同期加權報酬指數 ${percent(account.index_return)}`),
      card("現金", money(account.cash), account.payable ? `其中 ${money(account.payable)} 待扣款` : "沒有待扣款"),
      card("離最高點", percent(account.drawdown), "總資產從最高點回落的幅度")),
    panel("和大盤比起來如何", "累計報酬走勢", `${days.length} 天有紀錄`, chart(account.history),
      cashShare > 0.5
        ? el("p", "section-note", `目前總資產約 ${Math.round(cashShare * 100)}% 是現金，起伏自然比大盤小。跌得比大盤少，不代表選股比較好。`)
        : null,
      disclosure("每日數字", "由新到舊",
        table([["交易日"], ["總資產", true], ["累計報酬", true], ["加權報酬指數", true]],
          days.map((day) => [day.date, money(day.nav), percent(day.total_return), percent(day.index_return)])))),
    panel("目前持有什麼", "持倉", `${account.positions.length} 檔`, holdingsNote(rows), holdings),
  );
}

const SERIES = [
  { key: "total_return", name: "AI 模擬帳戶", className: "series-account" },
  { key: "index_return", name: "加權報酬指數", className: "series-index" },
];

function niceStep(span) {
  const raw = span / 5;
  const base = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((factor) => factor * base).find((step) => step >= raw);
}

function chart(history) {
  const last = history[history.length - 1];
  const legend = el("div", "chart-legend", ...SERIES.map((series) =>
    el("span", "", el("i", series.className), series.name, el("strong", "", percent(last[series.key])))));
  const holder = el("div", "chart-holder");
  const tip = el("div", "chart-tip");
  tip.hidden = true;
  const figure = el("figure", "chart", legend, holder);
  let width = 0;
  new ResizeObserver(() => {
    const next = Math.floor(holder.clientWidth);
    if (next && next !== width) {
      width = next;
      holder.replaceChildren(drawChart(history, width, tip), tip);
      tip.hidden = true;
    }
  }).observe(holder);
  return figure;
}

function drawChart(history, width, tip) {
  const root = byId("chart-template").content.firstElementChild.cloneNode(false);
  const make = (tag, attributes, text) => {
    const node = document.createElementNS(root.namespaceURI, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const height = width < 560 ? 240 : 320;
  const box = { left: 46, right: width - 62, top: 12, bottom: height - 28 };
  const values = history.flatMap((day) => SERIES.map((series) => day[series.key]));
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const step = niceStep(high - low || 0.01);
  const floor = Math.floor(low / step + 1e-9) * step;
  const ceiling = Math.max(Math.ceil(high / step - 1e-9) * step, floor + step);
  // Real dates, so days without a saved result keep their width.
  const times = history.map((day) => Date.parse(day.date));
  const span = times[times.length - 1] - times[0] || 1;
  const x = (index) => box.left + ((times[index] - times[0]) / span) * (box.right - box.left);
  const y = (value) => box.bottom - ((value - floor) / (ceiling - floor)) * (box.bottom - box.top);

  root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  root.setAttribute("width", width);
  root.setAttribute("height", height);
  const digits = step < 0.01 ? (step < 0.001 ? 2 : 1) : 0;
  for (let line = 0; line <= Math.round((ceiling - floor) / step); line += 1) {
    const value = floor + line * step;
    const zero = Math.abs(value) < step / 1000;
    root.append(
      make("line", { x1: box.left, x2: box.right, y1: y(value), y2: y(value), class: zero ? "axis-zero" : "axis-grid" }),
      make("text", { x: box.left - 8, y: y(value) + 4, class: "axis-text", "text-anchor": "end" }, percent(value, digits)),
    );
  }
  let labelled = -Infinity;
  history.forEach((day, index) => {
    const month = day.date.slice(0, 7);
    const starts = index === 0 || month !== history[index - 1].date.slice(0, 7);
    if (!starts || x(index) - labelled < 44) return;
    labelled = x(index);
    root.append(make("text", { x: x(index), y: height - 8, class: "axis-text" },
      `${Number(month.slice(5))} 月`));
  });

  const cursor = make("line", { y1: box.top, y2: box.bottom, class: "chart-cursor", visibility: "hidden" });
  root.append(cursor);
  const end = history.length - 1;
  const ends = SERIES.map((series) => y(history[end][series.key]));
  SERIES.forEach((series, order) => {
    const path = history.map((day, index) =>
      `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(day[series.key]).toFixed(1)}`).join("");
    root.append(
      make("path", { d: path, class: `chart-line ${series.className}` }),
      make("circle", { cx: x(end), cy: ends[order], r: 4.5, class: `chart-dot ${series.className}` }),
    );
    // Labels that would overlap stay in the legend, which always shows both.
    if (order === 0 || Math.abs(ends[0] - ends[1]) > 16) {
      root.append(make("text", { x: x(end) + 9, y: ends[order] + 4, class: "chart-label" },
        percent(history[end][series.key], 1)));
    }
  });
  const dots = SERIES.map((series) => make("circle", { r: 4.5, class: `chart-dot ${series.className}`, visibility: "hidden" }));
  root.append(...dots);

  let selected = end;
  const hide = () => {
    tip.hidden = true;
    for (const mark of [cursor, ...dots]) mark.setAttribute("visibility", "hidden");
  };
  const show = (index) => {
    selected = Math.min(end, Math.max(0, index));
    const day = history[selected];
    cursor.setAttribute("x1", x(selected));
    cursor.setAttribute("x2", x(selected));
    cursor.setAttribute("visibility", "visible");
    dots.forEach((dot, order) => {
      dot.setAttribute("cx", x(selected));
      dot.setAttribute("cy", y(day[SERIES[order].key]));
      dot.setAttribute("visibility", "visible");
    });
    tip.replaceChildren(
      el("small", "", day.date),
      ...SERIES.map((series) => el("p", "", el("i", series.className),
        el("strong", "", percent(day[series.key])), series.name)),
      el("p", "", el("i", ""), el("strong", "", money(day.nav)), "總資產"),
    );
    tip.hidden = false;
    const left = x(selected) + 14 + tip.offsetWidth > width ? x(selected) - 14 - tip.offsetWidth : x(selected) + 14;
    tip.style.left = `${Math.max(0, left)}px`;
  };
  const follow = (event) => {
    const position = event.clientX - root.getBoundingClientRect().left;
    const distance = history.map((day, index) => Math.abs(x(index) - position));
    show(distance.indexOf(Math.min(...distance)));
  };
  root.addEventListener("pointermove", follow);
  root.addEventListener("pointerdown", follow);
  root.addEventListener("pointerleave", hide);
  root.addEventListener("focus", () => show(selected));
  root.addEventListener("blur", hide);
  root.addEventListener("keydown", (event) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!move) return;
    event.preventDefault();
    show(selected + move);
  });
  return root;
}

/* ---------- 反思 ---------- */

function reflectionVerdict(item) {
  if (!item.completed) return item.status;
  if (item.keeps_method) return "沿用原本的方法。";
  return item.proposals.length ? "提出了改進方法，驗證後才會採用。" : "沒有提出方法調整。";
}

function lessonEntry(lesson) {
  return el("li", "", el("strong", "", lesson.status), lesson.text ? `：${lesson.text}` : "",
    lesson.result ? el("small", "", lesson.result) : null);
}

function renderReflections(items) {
  if (!items.length) {
    fill("reflections", empty("目前沒有可公開的反思紀錄。"));
    return;
  }
  fill("reflections", ...items.map((item) => el(
    "article", `reflection-card ${item.title === "月反思" ? "reflection-card--monthly" : "reflection-card--weekly"}`,
    el("h2", "", `${item.title}　${item.period_start} ～ ${item.period_end}`),
    el("p", "micro-note", item.completed ? `${item.status} · ${item.completed} 完成` : item.status),
    el("p", "report-copy", item.summary || "還沒有完成，不以固定文字代填。"),
    item.basis ? el("div", "reflection-block", el("h3", "", `判斷依據檢查：${item.basis.label}`),
      el("p", "", item.basis.text), el("p", "", `當時的資料：${item.basis.data}`)) : null,
    item.lessons.length ? el("div", "reflection-block", el("h3", "", "教訓追蹤"),
      el("ul", "", ...item.lessons.map(lessonEntry))) : null,
    item.proposals.length ? el("div", "reflection-block", el("h3", "", "提出的改進"),
      el("ul", "", ...item.proposals.map((proposal) => el("li", "", proposal.change, el("small", "", proposal.status))))) : null,
    item.completed ? el("p", "reflection-verdict", reflectionVerdict(item)) : null,
  )));
}

/* ---------- 頁面 ---------- */

function renderMetadata(metadata) {
  fill(
    "metadata",
    definition("系統版本", `v${metadata.product_version}`),
    definition("AI 型號", metadata.model_label || "未記錄"),
    definition("分析指示版本", metadata.prompt_version || "—"),
    definition("交易規則版本", metadata.strategy_version || "—"),
  );
}

function renderStale(snapshot) {
  const days = Math.floor((Date.now() - new Date(snapshot.generated_at).getTime()) / DAY_MS);
  const notice = byId("stale-notice");
  notice.hidden = days < STALE_DAYS;
  notice.replaceChildren(el("div", "", el("strong", "", `已經 ${days} 天沒有新資料`),
    el("p", "", "可能是休市，也可能是更新中斷。下面是最後一次成功更新的內容。")));
}

function renderSnapshot(snapshot) {
  current = snapshot;
  renderStale(snapshot);
  renderPerformance(snapshot.account);
  renderDecision(snapshot);
  renderWatch(snapshot);
  renderAnalysis(snapshot.analysis);
  renderSidebar(snapshot);
  renderTrades(snapshot.trades);
  renderAccount(snapshot.account, snapshot.trades);
  renderReflections(snapshot.reflections);
  renderMetadata(snapshot.metadata);
  if (snapshot.account) byId("baseline").textContent = `起點都是 ${snapshot.account.history[0].date}`;
  byId("loading").hidden = true;
  showView(location.hash.slice(1));
}

function showView(name, moveFocus = false) {
  if (!current) return;
  const target = VIEWS.includes(name) ? name : VIEWS[0];
  for (const view of VIEWS) byId(`view-${view}`).hidden = view !== target;
  for (const button of document.querySelectorAll("[data-view]")) {
    if (button.dataset.view === target) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (moveFocus) {
    window.scrollTo(0, 0);
    byId(`view-${target}`).querySelector("h1").focus({ preventScroll: true });
  }
}

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    history.pushState(null, "", `#${button.dataset.view}`);
    showView(button.dataset.view, true);
  });
}
window.addEventListener("popstate", () => showView(location.hash.slice(1)));

async function loadSnapshot() {
  try {
    const response = await fetch(DATA_URL, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const snapshot = await response.json();
    if (snapshot?.schema_version !== SUPPORTED_SCHEMA_VERSION) {
      throw new Error("Unsupported public snapshot schema");
    }
    renderSnapshot(snapshot);
  } catch (error) {
    console.error("Public snapshot could not be loaded", error);
    current = null;
    byId("loading").hidden = true;
    byId("load-error").hidden = false;
    for (const view of VIEWS) byId(`view-${view}`).hidden = true;
  }
}

loadSnapshot();
