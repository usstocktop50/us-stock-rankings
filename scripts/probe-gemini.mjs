// 一次性診斷（第 2 輪）：Google 搜尋在所有模型都被擋，改測兩條免費替代路：
// (A) Polygon 新聞 API（/v2/reference/news）  (B) Gemini url_context 工具（讀指定網址）
const gkey = process.env.GEMINI_API_KEY;
const pkey = process.env.POLYGON_API_KEY;
const base = "https://generativelanguage.googleapis.com/v1beta";
const H = { "Content-Type": "application/json", "x-goog-api-key": gkey };

console.log("== (A) Polygon 新聞 API ==");
for (const t of ["NVDA", "MU"]) {
  const r = await fetch(`https://api.polygon.io/v2/reference/news?ticker=${t}&limit=3&order=desc&sort=published_utc&apiKey=${pkey}`);
  const j = await r.json().catch(() => ({}));
  console.log(`[${t}] HTTP ${r.status} 筆數=${j.results?.length ?? 0} ${j.error ?? j.message ?? ""}`);
  for (const a of j.results ?? []) console.log(`   ${a.published_utc} | ${a.publisher?.name} | ${a.title?.slice(0, 90)} | 摘要${a.description ? a.description.length + "字" : "無"}`);
}
const all = await fetch(`https://api.polygon.io/v2/reference/news?limit=5&order=desc&sort=published_utc&apiKey=${pkey}`);
const aj = await all.json().catch(() => ({}));
console.log(`[全市場] HTTP ${all.status} 筆數=${aj.results?.length ?? 0}`);

console.log("\n== (B) Gemini url_context（讀指定網址） ==");
const urls = ["https://www.cnbc.com/markets/", "https://finance.yahoo.com/topic/stock-market-news/", "https://apnews.com/hub/stock-markets"];
for (const model of ["gemini-2.5-flash", "gemini-3.5-flash"]) {
  const body = {
    contents: [{ parts: [{ text: `讀這些網頁，用一句繁體中文說最新一則美股重點新聞：\n${urls.join("\n")}` }] }],
    tools: [{ url_context: {} }],
    generationConfig: { maxOutputTokens: 300, ...(/2\.5/.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}) },
  };
  const res = await fetch(`${base}/models/${model}:generateContent`, { method: "POST", headers: H, body: JSON.stringify(body) });
  const t = await res.text();
  if (!res.ok) {
    console.log(`[${model}] ❌ HTTP ${res.status} ${t.replace(/\s+/g, " ").slice(0, 300)}`);
    continue;
  }
  const d = JSON.parse(t);
  const txt = (d.candidates?.[0]?.content?.parts ?? []).map((p) => p.text || "").join("").trim();
  const meta = d.candidates?.[0]?.urlContextMetadata?.urlMetadata ?? [];
  console.log(`[${model}] ✅ 讀取狀態：${meta.map((m) => `${new URL(m.retrievedUrl).host}=${m.urlRetrievalStatus}`).join(", ") || "無紀錄"}`);
  console.log(`   回答：${txt.slice(0, 150)}`);
}
