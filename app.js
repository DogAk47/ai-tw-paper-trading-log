"use strict";

const DATA_URL = "data/latest.json";
const SUPPORTED_SCHEMA_VERSION = "public-daily-snapshot-v2";
// 較早的每日檔案用舊格式：沒有帳戶、買賣與反思，部分數字當時沒有公開。
const EARLIER_SCHEMA_VERSION = "public-daily-snapshot-v1";
const VIEWS = ["today", "days", "trades", "account", "reflections", "about"];
const STALE_DAYS = 4;
const ACTIONS = { BUY: "買進", SELL: "賣出", HOLD: "觀望" };
const OUTLOOK = { bullish: "偏多", neutral: "中性", defensive: "偏防守" };
const DAY_MS = 24 * 60 * 60 * 1000;
const FEW_BUYS = 30;
// 2026-12-24 以前已經公開的日期；之後的日期由每天的帳戶紀錄帶入。
const PUBLISHED_DAYS = {
  "2026-07": "21 22 23 27",
  "2026-08": "28",
  "2026-09": "01 03 04 07 09 10 14 15 21 24 28 30",
  "2026-10": "06 08 13 20 21 22 23 28 29 30",
  "2026-11": "02 03 04 05 06 09 10 11 13 16 17 18 19 20 23 24 25 26 27 30",
  "2026-12": "01 02 04 07 08 09 10 11 14 15 16 17 18 21 22 23 24",
};

let current = null;
let names = new Map();
let dayShown = null;
const savedDays = new Map();

/* ---------- 深色或淺色：沒選過就跟著電腦的設定 ---------- */

const root = document.documentElement;
try {
  const saved = localStorage.getItem("theme");
  if (saved === "light" || saved === "dark") root.dataset.theme = saved;
} catch { /* 瀏覽器不讓讀取時，跟著電腦的設定 */ }

function startTheme() {
  const button = byId("theme-switch");
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  const dark = () => (root.dataset.theme ? root.dataset.theme === "dark" : system.matches);
  const rename = () => { button.textContent = dark() ? "改用淺色" : "改用深色"; };
  button.addEventListener("click", () => {
    root.dataset.theme = dark() ? "light" : "dark";
    try { localStorage.setItem("theme", root.dataset.theme); } catch { /* 只影響這一次 */ }
    rename();
  });
  system.addEventListener("change", rename);
  rename();
}

/* ---------- 共用工具：一律以文字節點寫入，不解析資料內的標記 ---------- */

function byId(id) {
  return document.getElementById(id);
}

function kept(children) {
  return children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== "");
}

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...kept(children));
  return node;
}

function fill(id, ...children) {
  byId(id).replaceChildren(...kept(children));
}

function money(value) {
  return `NT$${Math.abs(value).toLocaleString("en-US")}`;
}

function signedMoney(value) {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${money(value)}`;
}

function wan(value) {
  return value < 10000 ? `${value.toLocaleString("en-US")} 元` : `${(value / 10000).toFixed(1).replace(".0", "")} 萬元`;
}

function percent(value, digits = 2) {
  const text = `${Math.abs(value * 100).toFixed(digits)}%`;
  if (Number(Math.abs(value * 100).toFixed(digits)) === 0) return text;
  return `${value > 0 ? "+" : "−"}${text}`;
}

function tone(value) {
  return value > 0 ? "positive" : value < 0 ? "negative" : "";
}

function dayLabel(value) {
  const [year, month, day] = value.split("-").map(Number);
  return `${month}/${day}（${"日一二三四五六"[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]}）`;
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

function plain(text) {
  return text.replaceAll("AI 主動 HOLD", "AI 決定觀望").replaceAll("主動 HOLD", "主動觀望");
}

function bullets(items, nothing) {
  return el("ul", "", items.length ? items.map((item) => el("li", "", item)) : el("li", "", nothing));
}

function definition(label, value) {
  return el("div", "", el("dt", "", label), el("dd", "", value));
}

function facts(...items) {
  return el("dl", "facts", items);
}

function empty(text) {
  return el("p", "empty", text);
}

function note(...text) {
  return el("p", "note", ...text);
}

function link(text, view) {
  const button = el("button", "link", text);
  button.type = "button";
  button.addEventListener("click", () => goTo(view));
  return button;
}

/* 每一段：標題在左，日期或連結在右，先用一句白話說重點。 */
function head(title, line, aside) {
  return [el("header", "head", el("h2", "", title), aside ? el("p", "", aside) : null), line ? el("p", "line", line) : null];
}

function block(title, line, aside, ...children) {
  return el("section", "block", head(title, line, aside), ...children);
}

function pro(title, ...children) {
  return el("details", "pro", el("summary", "", title), el("div", "pro-body", ...children));
}

function more(title, ...children) {
  return el("details", "more", el("summary", "", title), ...children);
}

function side(action) {
  return el("span", `side side-${action.toLowerCase()}`, ACTIONS[action]);
}

function figure(title, value, about, valueClass) {
  return el("div", "", el("h2", "", title), el("p", `figure ${valueClass || ""}`.trim(), value), el("p", "", about));
}

function table(columns, rows, className) {
  const top = el("tr", "");
  for (const [name, numeric] of columns) {
    const cell = el("th", numeric ? "number" : "", name);
    cell.scope = "col";
    top.append(cell);
  }
  const body = rows.map((row) =>
    el("tr", "", ...row.map((value, index) => {
      const [name, numeric] = columns[index];
      const cell = value instanceof HTMLTableCellElement ? value : el("td", numeric ? "number" : "", value);
      cell.dataset.label = name;
      return cell;
    })));
  return el("div", "scroll", el("table", className, el("thead", "", top), el("tbody", "", ...body)));
}

/* ---------- 決策與觀望：首頁和每日決策共用 ---------- */

function reasons(item) {
  return [
    el("h4", "", "風險"), bullets(item.risk_flags, "沒有記錄"),
    el("h4", "", "改變看法的條件"), bullets(item.invalidation_conditions, "沒有記錄"),
  ];
}

function opinion(action) {
  return el("details", "opinion",
    el("summary", "", side(action.action), el("strong", "", securityLabel(action)),
      el("span", "brief", action.action === "HOLD" ? null : `${action.target_lots} 張。`, action.thesis)),
    el("div", "pro-body", el("h4", "", "AI 的理由"), el("p", "", action.thesis), reasons(action),
      note(`AI 的信心 ${Math.round(action.confidence * 100)}%`)));
}

function decisionHeadline({ actions }) {
  const chosen = actions.filter((action) => action.action !== "HOLD");
  if (!actions.length) return "AI 完成分析，沒有提出個別行動。";
  if (!chosen.length) return `看過 ${actions.length} 檔，這次不買也不賣。`;
  return ["BUY", "SELL"].map((kind) => [ACTIONS[kind], chosen.filter((action) => action.action === kind)])
    .filter(([, items]) => items.length)
    .map(([name, items]) => `決定${name}${items.map(securityLabel).join("、")}`).join("；").concat("。");
}

// 公開時間早於決策期限（隔天 08:00）：那時沒有決策，不代表最後沒有完成。
function publishedBeforeDeadline(snapshot) {
  return Date.parse(snapshot.generated_at) < Date.parse(`${snapshot.market_date}T08:00:00+08:00`) + 86400000;
}

function renderDecisionInto(snapshot, title, aside) {
  if (snapshot.run_status !== "COMPLETED" || !snapshot.decision) {
    const review = snapshot.reason_code === "ACCOUNT_RESULTS_REVIEW_REQUIRED";
    const early = !review && publishedBeforeDeadline(snapshot);
    return [head(title, review ? "帳務待查，暫停公開結果。" : early ? "當晚公開時，分析還沒有完成。" : "這一天沒有完成分析。", aside),
      el("p", "", plain(snapshot.status_message)), review || /不代表|不等於/.test(snapshot.status_message) ? null : note("沒有完成，不等於 AI 決定觀望。"),
      early ? note("公開之後才完成的分析，不會補到這裡。") : null];
  }
  const { actions, portfolio_summary: summary, portfolio_view: outlook } = snapshot.decision;
  const trades = actions.filter((action) => action.action !== "HOLD");
  const holds = actions.filter((action) => action.action === "HOLD");
  const list = (items) => el("div", "opinions", items.map(opinion));
  return [
    head(title, decisionHeadline(snapshot.decision), aside),
    trades.length ? list(trades) : null,
    trades.length ? note("這是決定，還不是成交。隔一個交易日才會用開盤價模擬成交。") : null,
    el("p", "", summary),
    note(`整體看法：${OUTLOOK[outlook] || "—"}`),
    holds.length ? more(`觀望的 ${holds.length} 檔與理由`, list(holds)) : null,
  ];
}

function watchList(items) {
  if (!items.length) return empty("這次沒有優先觀望名單，也不以成交值排名代替。");
  return el("div", "rows", items.map((item) =>
    el("details", "row watch-row",
      el("summary", "", el("span", "rank", String(item.rank)), el("strong", "", securityLabel(item)),
        el("span", "waiting", item.missing_buy_conditions.join("；") || "沒有列出缺少的條件")),
      el("div", "pro-body", el("h4", "", "AI 的理由"), el("p", "", item.observation_reason), reasons(item)))));
}

function fullAnalysis(analysis) {
  if (!analysis) return null;
  const part = (title, text) => el("div", "", el("h4", "", title), el("p", "", text));
  return pro("當天的完整分析", el("div", "columns",
    part("市場", analysis.market), part("持股與資金", analysis.portfolio), part("財務", analysis.financial),
    part("風險", analysis.risk), part("下一個交易日", analysis.next_session_plan),
    el("div", "", el("h4", "", "還缺的資料"), bullets(analysis.data_gaps, "這次沒有另外標示的缺口。"))));
}

/* ---------- 首頁 ---------- */

function resultWords(account) {
  const change = account.nav - account.initial_capital;
  return el("p", "", change ? `比本金${change > 0 ? "多" : "少"} ${money(change)}（` : "和本金一樣（",
    el("span", tone(account.total_return), percent(account.total_return)),
    `）。同期大盤 ${percent(account.index_return)}。`);
}

function cashNote(account) {
  const share = 1 - account.holdings_value / account.nav;
  return share > 0.5
    ? note(`目前約 ${Math.round(share * 100)}% 是現金，起伏自然比大盤小。跌得比大盤少，不代表選股比較好。`)
    : null;
}

function renderPerformance(account) {
  if (!account) {
    fill("performance", head("總資產", "目前沒有可公開的帳戶結果。"), note("帳務待查時會先停止公開數字，不用舊數字代替。"));
    return;
  }
  fill("performance",
    el("header", "head", el("h2", "", "總資產"), el("p", "", `${dayLabel(account.as_of)}收盤`)),
    el("div", "total-words", el("p", "total-number", money(account.nav)), resultWords(account), cashNote(account)),
    chart(account.history, true));
}

function renderMoney(account, trades) {
  byId("money").hidden = !account;
  if (!account) return;
  const cash = account.nav - account.holdings_value;
  const share = Math.round((cash / account.nav) * 100);
  const bar = el("div", "split", el("span", ""), account.holdings_value ? el("i", "") : null);
  bar.setAttribute("aria-hidden", "true");
  bar.children[0].style.flexGrow = cash;
  if (bar.children[1]) bar.children[1].style.flexGrow = account.holdings_value;
  const rows = account.positions.map((item) => {
    const cost = remainingCost(item, account, trades);
    const gain = cost ? item.market_value - cost : null;
    const lots = item.shares % 1000 ? `${item.shares.toLocaleString("en-US")} 股` : `${item.shares / 1000} 張`;
    return el("p", "holding", el("strong", "", securityLabel(item)), el("span", "", lots),
      gain ? el("span", "", gain > 0 ? "目前賺 " : "目前賠 ", el("b", tone(gain), `${Math.abs(gain).toLocaleString("en-US")} 元`)) : null);
  });
  fill("money", head("資產分配", null, link("完整帳戶", "account")),
    el("p", "line split-key", el("span", "", el("b", "key-cash"), `現金 ${wan(cash)}・${share}%`),
      el("span", "", el("b", "key-stock"), `股票 ${wan(account.holdings_value)}・${100 - share}%`)),
    bar, rows.length ? rows : el("p", "", account.positions_note || "目前沒有持股。"));
}

function renderWatch(snapshot) {
  fill("watch", head("優先觀望", "AI 想多了解的前五名，不代表要買。"), watchList(snapshot.watch_candidates),
    snapshot.watch_candidates.length ? note("名稱下方是 AI 還在等的資料或條件。") : null);
}

function renderSidebar(snapshot) {
  const latest = ["週反思", "月反思"].map((title) =>
    [title, snapshot.reflections.find((item) => item.title === title)]);
  fill("reflection-digest", head("反思", null, link("所有反思", "reflections")),
    el("ul", "plain-rows", latest.map(([title, item]) => el("li", "", el("strong", "", `最近一次${title}`),
      el("span", "", item ? reflectionVerdict(item) : "目前沒有可公開的紀錄。",
        item ? el("small", "", `${dayLabel(item.period_start)}到 ${dayLabel(item.period_end)}`) : null)))));
  fill("freshness", head("資料日期"),
    facts(definition("最近的分析", snapshot.market_date),
      definition("帳戶結算", snapshot.account ? snapshot.account.as_of : "—"),
      definition("網頁更新", taipeiTime(snapshot.generated_at))),
    note("每個交易日深夜更新，不是即時行情。"));
}

/* ---------- 每日決策 ---------- */

function availableDays() {
  const days = new Set(Object.entries(PUBLISHED_DAYS).flatMap(([month, list]) =>
    list.split(" ").map((day) => `${month}-${day}`)));
  const newest = [...days].sort().pop();
  for (const { date } of current.account?.history || []) if (date > newest) days.add(date);
  days.add(current.market_date);
  return [...days].filter((day) => day <= current.market_date).sort().reverse();
}

function dayButton(text, day, className) {
  const button = el("button", className, text);
  button.type = "button";
  button.addEventListener("click", () => goTo("days", day));
  return button;
}

function renderPicker(days, chosen) {
  const at = days.indexOf(chosen);
  const months = [...new Set(days.map((day) => day.slice(0, 7)))];
  const strip = (month) => el("div", "", el("h3", "sub", `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5))} 月`),
    el("div", "day-strip", days.filter((day) => day.startsWith(month)).reverse().map((day) => {
      const button = dayButton(`${Number(day.slice(5, 7))}/${Number(day.slice(8))}`, day, day === chosen ? "day-chosen" : "");
      if (day === chosen) button.setAttribute("aria-current", "true");
      return button;
    })));
  const calendar = more("選擇其他日期", months.map(strip));
  calendar.open = byId("day-picker").querySelector("details")?.open || false;
  fill("day-picker", el("div", "day-bar",
    el("p", "line", `${chosen.slice(0, 4)} 年 ${dayLabel(chosen)}`),
    el("div", "day-nav",
      at < days.length - 1 ? dayButton(`‹ ${dayLabel(days[at + 1])}`, days[at + 1], "") : null,
      at > 0 ? dayButton(`${dayLabel(days[at - 1])} ›`, days[at - 1], "") : null)),
  calendar);
}

// 發布檢查只核准這個寫法：只能讀本站 data/ 底下以日期命名的檔案。
function dayUrl(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Unsupported public day");
  return `data/${day}.json`;
}

async function loadDay(day) {
  if (day === current.market_date) return current;
  if (!savedDays.has(day)) {
    const response = await fetch(dayUrl(day));
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const saved = await response.json();
    if (![EARLIER_SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSION].includes(saved?.schema_version) || saved.market_date !== day) {
      throw new Error("Unsupported public day");
    }
    // 最早的檔案只有代號；同一檔股票在其他日期出現過的名稱可以沿用。
    for (const item of [...(saved.decision?.actions || []), ...saved.watch_candidates]) {
      if (!item.security_label && names.has(item.symbol)) item.security_label = names.get(item.symbol);
    }
    savedDays.set(day, saved);
  }
  return savedDays.get(day);
}

function dayResult(day) {
  const point = current.account?.history.find((item) => item.date === day);
  if (!point) return null;
  return el("section", "figures", figure("當天總資產", money(point.nav), `${dayLabel(day)}收盤`),
    figure("累計報酬", percent(point.total_return), "從開始到這一天", tone(point.total_return)),
    figure("同期大盤", percent(point.index_return), "加權報酬指數"));
}

async function showDay(wanted) {
  const days = availableDays();
  const day = days.includes(wanted) ? wanted : days[0];
  if (dayShown === day) return;
  dayShown = day;
  renderPicker(days, day);
  fill("analysis", empty("正在讀取這一天的資料。"));
  let content;
  try {
    const saved = await loadDay(day);
    content = saved
      ? [dayResult(day),
        el("section", "block", renderDecisionInto(saved, "當天的決策"), fullAnalysis(saved.analysis),
          saved.schema_version === EARLIER_SCHEMA_VERSION && saved.decision
            ? note("這一天使用較早的公開格式，部分數字當時沒有公開。") : null),
        saved.decision ? block("優先觀望", "AI 當天想多了解的前五名，不代表要買。", null, watchList(saved.watch_candidates)) : null]
      : [dayResult(day), block("當天的決策", "這一天沒有公開的決策紀錄。")];
  } catch (error) {
    console.error("Public day could not be loaded", error);
    if (dayShown === day) dayShown = null;
    content = [block("當天的決策", "這一天的資料暫時讀不到。", null, el("p", "", "請稍後再選一次；沒有用其他日期的內容代替。"))];
  }
  if (dayShown === day || dayShown === null) fill("analysis", ...content);
}

/* ---------- 買賣紀錄 ---------- */

function tradeEntry(item, day, words, details) {
  return el("article", "entry",
    el("div", "entry-when", el("span", "", dayLabel(day)), side(item.side)),
    el("div", "", el("h3", "", securityLabel(item)), el("p", "", ...words),
      pro("費用、日期與 AI 的理由", details,
        el("h4", "", "AI 當時的理由"), el("p", "", item.thesis || "沒有保存理由"), reasons(item),
        item.confidence_pct ? note(`AI 當時的信心 ${item.confidence_pct}`) : null)));
}

function filledEntry(item) {
  const buy = item.side === "BUY";
  const words = [`${item.quantity}，每股 ${item.price} 元，${buy ? "付出" : "收回"} ${money(item.net_amount)}。`];
  const gain = !buy && item.realized !== null;
  if (gain) {
    const share = item.realized_pct ? `（${item.realized_pct.replace("-", "−")}）` : "";
    words.push("這筆", item.realized < 0 ? "賠 " : "賺 ", el("strong", tone(item.realized), `${money(item.realized)}${share}`), "。");
  }
  return tradeEntry(item, item.trade_date, words, facts(
    definition("成交金額", money(item.gross_amount)), definition("手續費與稅", money(item.fee + item.tax)),
    definition("決定日期", item.decision_date), definition("成交日期", item.trade_date), definition("交割日", item.settlement_date)));
}

function pendingEntry(item) {
  return tradeEntry(item, item.decision_date, [`${item.quantity}，等待下一個交易日的開盤價。`], facts(
    definition("決定日期", item.decision_date), definition("當天收盤價", item.estimated_price || "—"),
    item.reserved_amount ? definition("先保留的資金", money(item.reserved_amount)) : null));
}

function unfilledEntry(item) {
  return tradeEntry(item, item.decision_date, [`${item.quantity}，沒有成交：${item.unfilled_reason || "沒有記錄原因"}`], null);
}

function renderTrades(trades, account) {
  if (!trades) {
    fill("trades", el("section", "block", empty("目前沒有可公開的買賣紀錄。帳務待查時會先停止公開。")));
    return;
  }
  const total = trades.buy_count + trades.sell_count;
  const realized = trades.realized_total;
  const listed = (rows, count) => (rows.length < count ? `${count} 筆，列出最近 ${rows.length} 筆` : `${count} 筆`);
  fill("trades",
    el("section", "figures",
      figure("已實現損益", realized === null ? "—" : signedMoney(realized),
        realized === null ? (trades.sell_count ? "部分賣出尚無損益紀錄" : "還沒有賣出過") : "已經賣掉的，扣完手續費和稅",
        realized === null ? "" : tone(realized)),
      figure("成交次數", String(total), `買進 ${trades.buy_count} 次、賣出 ${trades.sell_count} 次`),
      figure("等待成交", String(trades.pending.length), trades.pending.length ? "以指定交易日的開盤價判定" : "目前沒有等待中的委託"),
      figure("累計費用", money(trades.costs_total), "手續費加交易稅")),
    trades.pending.length ? block("等待成交", null, `${trades.pending.length} 筆`, trades.pending.map(pendingEntry)) : null,
    renderComparison(trades, account),
    block("已成交", null, `由新到舊・${listed(trades.filled, total)}`,
      trades.filled.length ? trades.filled.map(filledEntry) : empty("還沒有任何成交。")),
    trades.unfilled.length
      ? el("section", "block", more(`沒有成交的委託（${listed(trades.unfilled, trades.unfilled_count)}，不計入損益）`,
        trades.unfilled.map(unfilledEntry)))
      : null);
}

/* ---------- 每筆買進和同期大盤 ---------- */

// 買進付出的錢，和「賣出收回的錢」或「目前市值」相比；大盤取同一段期間：
// 決定日收盤（買進前一個交易日）到賣出前一個交易日收盤，或到最近一次結算。
// 分批賣出、股數對不上或缺少大盤資料時不比較，不猜數字。
function buyResults(trades, account) {
  if (!account || trades.filled.length !== trades.buy_count + trades.sell_count) return [];
  const market = new Map(account.history.map((day) => [day.date, 1 + day.index_return]));
  const lots = [];
  for (const trade of [...trades.filled].reverse()) {
    if (trade.trade_date > account.as_of) continue;
    let shares = tradedShares(trade.quantity);
    if (trade.side === "BUY") {
      lots.push({ trade, shares, left: shares, exits: [] });
      continue;
    }
    for (const lot of lots) {
      if (lot.trade.symbol !== trade.symbol || !lot.left || !shares) continue;
      const sold = Math.min(lot.left, shares);
      lot.left -= sold;
      shares -= sold;
      lot.exits.push(trade);
    }
  }
  return lots.map((lot) => {
    const { trade, shares, left, exits } = lot;
    const item = account.positions.find((position) => position.symbol === trade.symbol);
    const open = lots.filter((other) => other.trade.symbol === trade.symbol).reduce((sum, other) => sum + other.left, 0);
    let value = null;
    if (left === shares && item && item.shares === open && !item.pending_shares) value = (item.market_value * shares) / item.shares;
    if (!left && exits.length === 1) value = (exits[0].net_amount * shares) / tradedShares(exits[0].quantity);
    const start = market.get(trade.decision_date);
    const end = market.get(left ? account.as_of : exits[exits.length - 1].decision_date);
    const known = Number.isFinite(value) && start && end;
    return { trade, held: left > 0, exit: left ? null : exits[exits.length - 1],
      stock: known ? value / trade.net_amount - 1 : null, index: known ? end / start - 1 : null };
  }).reverse();
}

function renderComparison(trades, account) {
  const results = buyResults(trades, account);
  const known = results.filter((row) => row.stock !== null);
  if (!known.length) return null;
  const wins = known.filter((row) => row.stock > row.index).length;
  const values = known.flatMap((row) => [row.stock, row.index]);
  const low = Math.min(0, ...values);
  const span = Math.max(0, ...values) - low || 1;
  const bar = (name, value, className) => {
    const track = el("span", "versus-track", el("i", className));
    track.setAttribute("aria-hidden", "true");
    track.style.setProperty("--zero", `${(-low / span) * 100}%`);
    track.firstChild.style.left = `${((Math.min(0, value) - low) / span) * 100}%`;
    track.firstChild.style.width = `${(Math.abs(value) / span) * 100}%`;
    return el("div", "versus-line", el("span", "", name), track, el("b", tone(value), percent(value)));
  };
  return block("每筆買進和同期大盤", `${known.length} 筆買進，${wins} 筆贏過大盤。`, null,
    known.length < FEW_BUYS ? note(`只有 ${known.length} 筆，還不能說明 AI 會不會選股。`) : null,
    el("ul", "versus", results.map(({ trade, held, exit, stock, index }) => el("li", "",
      el("div", "", el("strong", "", securityLabel(trade)),
        el("small", "", `${dayLabel(trade.trade_date)}買進，${held ? "還持有" : `${dayLabel(exit.trade_date)}賣出`}`)),
      stock === null
        ? el("p", "empty", "分批賣出或資料不完整，不直接比較。")
        : el("div", "", bar("這檔", stock, "bar-account"), bar("大盤", index, "bar-index"),
          el("p", "note", stock > index ? "贏大盤 " : stock < index ? "輸大盤 " : "和大盤一樣 ",
            `${Math.abs((stock - index) * 100).toFixed(2)} 個百分點`))))),
    pro("計算方式",
      el("p", "", "這檔：買進付出的錢（含手續費），和賣出收回的錢或最近一次收盤市值相比。還持有的，尚未扣除將來賣出的手續費和稅。"),
      el("p", "", "大盤：加權報酬指數，從買進前一個交易日的收盤，算到賣出前一個交易日或最近一次結算的收盤。"),
      el("p", "", "大盤已包含配息；股票這邊沒有加計配息，對股票稍微不利。")));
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
  return el("p", "", missing ? `不含成本無法核對的 ${missing} 檔，未實現損益合計 ` : "未實現損益合計 ",
    el("strong", tone(total), signedMoney(total)), "。");
}

function dailyTable(days) {
  return table([["交易日"], ["總資產", true], ["累計報酬", true], ["大盤", true]],
    days.map((day) => [day.date, money(day.nav), percent(day.total_return), percent(day.index_return)]));
}

function renderAccount(account, trades) {
  if (!account) {
    fill("account", el("section", "block", empty("目前沒有可公開的帳戶結果。帳務待查時會先停止公開數字。")));
    return;
  }
  const rows = account.positions.map((item) => ({ item, cost: remainingCost(item, account, trades) }));
  const days = [...account.history].reverse();
  fill("account",
    el("section", "figures",
      figure("總資產", money(account.nav), `${dayLabel(account.as_of)}收盤`),
      figure("累計報酬", percent(account.total_return), `同期大盤 ${percent(account.index_return)}`, tone(account.total_return)),
      figure("現金", money(account.cash), account.payable ? `其中 ${money(account.payable)} 待扣款` : "沒有待扣款"),
      figure("離最高點", percent(account.drawdown), "總資產從最高點回落的幅度")),
    block("持股", rows.length ? null : account.positions_note || "目前沒有持股。", rows.length ? `${rows.length} 檔` : null,
      rows.length
        ? [holdingsNote(rows),
          table([["股票"], ["股數", true], ["均價", true], ["收盤價", true], ["市值", true], ["未實現損益", true], ["占總資產", true]],
            rows.map(positionRow), "holdings"),
          note("均價已包含買進手續費；未實現損益還沒扣除將來賣出的手續費和交易稅。")]
        : null),
    block("累計報酬走勢", null, `${days.length} 天有紀錄`, cashNote(account), chart(account.history, false),
      note("大盤使用加權報酬指數，已包含配息。")),
    block("每日數字", null, "由新到舊", dailyTable(days.slice(0, 5)),
      days.length > 5 ? more(`更早的紀錄（${days.length - 5} 天）`, dailyTable(days.slice(5))) : null));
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

function chart(history, compact) {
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
      holder.replaceChildren(drawChart(history, width, tip, compact), tip);
      tip.hidden = true;
    }
  }).observe(holder);
  return figure;
}

function drawChart(history, width, tip, compact) {
  const root = byId("chart-template").content.firstElementChild.cloneNode(false);
  const make = (tag, attributes, text) => {
    const node = document.createElementNS(root.namespaceURI, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const height = compact ? 210 : width < 560 ? 240 : 320;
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
  if (item.keeps_method) return "維持原本的投資方法。";
  return item.proposals.length ? "提出改善做法，要先通過檢查才會使用。" : "沒有提出方法調整。";
}

function lessonEntry(lesson) {
  return el("li", "", el("strong", "", lesson.status), lesson.text ? `：${lesson.text}` : "",
    lesson.result ? el("small", "", lesson.result) : null);
}

function reflectionEntry(item, index) {
  const row = el("details", "row",
    el("summary", "", el("span", "", el("strong", "", `${item.title}　${dayLabel(item.period_start)}到 ${dayLabel(item.period_end)}`),
      el("small", "", reflectionVerdict(item)))),
    el("div", "pro-body",
      el("p", "", item.summary || "還沒有完成，不以固定文字代填。"),
      item.basis ? [el("h4", "", `判斷依據檢查：${item.basis.label}`), el("p", "", item.basis.text),
        note(`當時的資料：${item.basis.data}`)] : null,
      item.lessons.length ? [el("h4", "", "教訓追蹤"), el("ul", "", item.lessons.map(lessonEntry))] : null,
      item.proposals.length ? [el("h4", "", "提出的改進"),
        el("ul", "", item.proposals.map((proposal) => el("li", "", proposal.change, el("small", "", proposal.status))))] : null,
      note(item.completed ? `${item.status}・${item.completed} 完成` : item.status)));
  row.open = index === 0;
  return row;
}

function renderReflections(items) {
  fill("reflections", head("週反思與月反思", "AI 比較當初的判斷與後來的結果，再決定要不要調整方法。", items.length ? `${items.length} 次` : null),
    items.length ? el("div", "rows", items.map(reflectionEntry)) : empty("目前沒有可公開的反思紀錄。"));
}

/* ---------- 頁面 ---------- */

function renderMetadata(metadata) {
  fill("metadata",
    definition("系統版本", `v${metadata.product_version}`),
    definition("AI 型號", metadata.model_label || "未記錄"),
    definition("分析指示版本", metadata.prompt_version || "—"),
    definition("交易規則版本", metadata.strategy_version || "—"));
}

function renderStale(snapshot) {
  const days = Math.floor((Date.now() - new Date(snapshot.generated_at).getTime()) / DAY_MS);
  byId("stale-notice").hidden = days < STALE_DAYS;
  fill("stale-notice", el("h2", "", `已經 ${days} 天沒有新資料`),
    el("p", "", "可能是休市，也可能是更新中斷。下面是最後一次成功更新的內容。"));
}

function rememberNames(snapshot) {
  const items = [snapshot.decision?.actions, snapshot.watch_candidates, snapshot.account?.positions,
    snapshot.trades?.filled, snapshot.trades?.pending, snapshot.trades?.unfilled].flat().filter(Boolean);
  names = new Map(items.filter((item) => item.security_label).map((item) => [item.symbol, item.security_label]));
}

function renderSnapshot(snapshot) {
  current = snapshot;
  rememberNames(snapshot);
  renderStale(snapshot);
  renderPerformance(snapshot.account);
  fill("decision", renderDecisionInto(snapshot, "最近決策", [`${dayLabel(snapshot.market_date)}　`, link("其他日期", "days")]),
    fullAnalysis(snapshot.analysis));
  renderMoney(snapshot.account, snapshot.trades);
  renderWatch(snapshot);
  renderSidebar(snapshot);
  renderTrades(snapshot.trades, snapshot.account);
  renderAccount(snapshot.account, snapshot.trades);
  renderReflections(snapshot.reflections);
  renderMetadata(snapshot.metadata);
  if (snapshot.account) byId("baseline").textContent = `起點都是 ${snapshot.account.history[0].date}`;
  byId("loading").hidden = true;
  showView();
}

/* 網址記住目前的頁面和日期，例如 #days/2026-12-23。 */
function showView(moveFocus = false) {
  if (!current) return;
  const [name, day] = location.hash.slice(1).split("/");
  const target = VIEWS.includes(name) ? name : VIEWS[0];
  for (const view of VIEWS) byId(`view-${view}`).hidden = view !== target;
  for (const button of document.querySelectorAll("[data-view]")) {
    if (button.dataset.view === target) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (target === "days") showDay(day);
  if (moveFocus) {
    window.scrollTo(0, 0);
    byId(`view-${target}`).querySelector("h1").focus({ preventScroll: true });
  }
}

function goTo(view, day) {
  const same = view === "days" && !byId("view-days").hidden;
  history.pushState(null, "", `#${view}${day ? `/${day}` : ""}`);
  showView(!same);
}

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

document.addEventListener("DOMContentLoaded", () => {
  startTheme();
  for (const button of document.querySelectorAll("[data-view]")) {
    button.addEventListener("click", () => goTo(button.dataset.view));
  }
  window.addEventListener("popstate", () => showView());
  loadSnapshot();
});
