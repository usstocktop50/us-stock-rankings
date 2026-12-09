// 一次性診斷（第 3 輪）：用真實榜單 + Polygon 新聞跑一次「焦點 + 新進榜原因」合併請求，量 token 用量與耗時。
import { readFileSync } from "node:fs";
const gkey = process.env.GEMINI_API_KEY;
const pkey = process.env.POLYGON_API_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const data = JSON.parse(readFileSync("public/rankings.json", "utf8"));
const top = data.rows.slice(0, 8);
const fresh = data.rows.filter((r) => r.isNew);
console.log(`資料日 ${data.asOf.slice(0, 10)}｜焦點取前 ${top.length} 檔｜新進榜 ${fresh.length} 檔`);

// Polygon 新聞（免費版約每分鐘 5 次 → 每次間隔 12.5 秒）
const t0 = Date.now();
const news = new Map();
const tickers = [...new Set([...top, ...fresh].map((r) => r.symbol))];
for (const [i, sym] of tickers.entries()) {
  if (i > 0) await sleep(12_500);
  const r = await fetch(
    `https://api.polygon.io/v2/reference/news?ticker=${encodeURIComponent(sym)}&limit=3&order=desc&sort=published_utc&apiKey=${pkey}`,
  );
  const j = await r.json().catch(() => ({}));
  news.set(
    sym,
    (j.results ?? []).map((a) => ({ t: a.published_utc?.slice(0, 10), title: a.title ?? "", desc: a.description ?? "" })),
  );
  console.log(`  ${sym}: HTTP ${r.status}, ${news.get(sym).length} 篇`);
}
const polygonSec = Math.round((Date.now() - t0) / 1000);
console.log(`Polygon 查 ${tickers.length} 檔新聞，耗時 ${polygonSec} 秒`);

function buildPrompt(maxDesc) {
  const block = (r) => {
    const items = (news.get(r.symbol) ?? [])
      .map((a) => `  - [${a.t}] ${a.title}${a.desc ? "：" + (maxDesc ? a.desc.slice(0, maxDesc) : a.desc) : ""}`)
      .join("\n");
    return `${r.symbol} | ${r.name} | ${r.theme} | ${r.changePercent.toFixed(2)}% | $${(r.dollarVolume / 1e9).toFixed(1)}B\n${items || "  （無新聞）"}`;
  };
  return `今天分析的是美股 ${data.asOf.slice(0, 10)} 的資料。以下是成交金額最高的個股與其最新新聞：
${top.map(block).join("\n")}

以下是今天首次進入成交值前 50 的新進榜個股與其最新新聞：
${fresh.map(block).join("\n")}

只根據上面的資料與新聞，用繁體中文完成：
1. highlights：2–4 句總結本日成交重點。
2. eventsPast：新聞中已發生、與這些個股相關的重大事件，最多 5 筆（title + detail）。
3. eventsUpcoming：新聞中提到、未來幾天的重要事件，最多 5 筆（date + title + detail）；沒有就給空陣列。
4. newEntrants：每檔新進榜個股一句話（20 字內）說明可能原因；新聞無明確原因就說「近期無明確個股消息」。
不要編造新聞以外的事件。`;
}

const schema = {
  type: "OBJECT",
  properties: {
    highlights: { type: "STRING" },
    eventsPast: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { title: { type: "STRING" }, detail: { type: "STRING" } } },
    },
    eventsUpcoming: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { date: { type: "STRING" }, title: { type: "STRING" }, detail: { type: "STRING" } },
      },
    },
    newEntrants: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { symbol: { type: "STRING" }, reason: { type: "STRING" } } },
    },
  },
  required: ["highlights", "eventsPast", "eventsUpcoming", "newEntrants"],
};

for (const [label, maxDesc] of [
  ["摘要全文", 0],
  ["每篇前 300 字", 300],
]) {
  const prompt = buildPrompt(maxDesc);
  const t1 = Date.now();
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": gkey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.4,
          maxOutputTokens: 4096,
          thinkingConfig: { thinkingBudget: 0 },
          responseMimeType: "application/json",
          responseSchema: schema,
        },
      }),
    },
  );
  const body = await res.text();
  console.log(`\n=== ${label}（提示 ${prompt.length} 字元）===`);
  if (!res.ok) {
    console.log(`❌ HTTP ${res.status} ${body.replace(/\s+/g, " ").slice(0, 300)}`);
    continue;
  }
  const d = JSON.parse(body);
  const u = d.usageMetadata ?? {};
  console.log(
    `Gemini 回報：輸入 ${u.promptTokenCount} token、輸出 ${u.candidatesTokenCount} token、合計 ${u.totalTokenCount} token｜耗時 ${Math.round((Date.now() - t1) / 1000)} 秒`,
  );
  console.log(`結束原因：${d.candidates?.[0]?.finishReason}`);
  let out;
  try {
    out = JSON.parse((d.candidates?.[0]?.content?.parts ?? []).map((p) => p.text || "").join(""));
  } catch (e) {
    console.log(`❌ 輸出 JSON 壞掉：${e.message.slice(0, 80)}`);
    continue;
  }
  console.log(`成交重點：${out.highlights}`);
  for (const e of out.eventsPast ?? []) console.log(`  已發生｜${e.title}：${e.detail}`);
  for (const e of out.eventsUpcoming ?? []) console.log(`  即將　｜${e.date} ${e.title}：${e.detail}`);
  for (const n of out.newEntrants ?? []) console.log(`  新進榜｜${n.symbol}：${n.reason}`);
}
