// 一次性診斷：用 CI 裡的 GEMINI_API_KEY 實測各模型「不搜尋」與「Google 搜尋」是否可用，印出完整錯誤（含 quotaId）。
const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.log("沒有 GEMINI_API_KEY");
  process.exit(1);
}
const base = "https://generativelanguage.googleapis.com/v1beta";
const H = { "Content-Type": "application/json", "x-goog-api-key": key };

const list = await fetch(`${base}/models?pageSize=200`, { headers: H }).then((r) => r.json());
const models = (list.models ?? [])
  .filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
  .map((m) => m.name.replace("models/", ""));
console.log("可用模型：", models.join(", "));

// 只測 flash 系列的穩定版（免費方案主力），避免浪費額度。
const pick = models.filter((m) => /flash/.test(m) && !/(preview|exp|tts|image|live|audio|thinking|-\d{3}$)/.test(m));
console.log("本次測試：", pick.join(", "));

async function call(model, grounded) {
  const body = {
    contents: [{ parts: [{ text: grounded ? "用一句繁體中文說昨天美股收盤最重要的一則新聞。" : "用一句繁體中文說哈囉。" }] }],
    generationConfig: { maxOutputTokens: 200, ...(/2\.5/.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}) },
    ...(grounded ? { tools: [{ google_search: {} }] } : {}),
  };
  const res = await fetch(`${base}/models/${model}:generateContent`, { method: "POST", headers: H, body: JSON.stringify(body) });
  const t = await res.text();
  if (!res.ok) {
    let info = t;
    try {
      const e = JSON.parse(t).error;
      const v = (e.details ?? []).flatMap((d) => d.violations ?? []).map((x) => `${x.quotaId} limit=${x.quotaValue ?? "?"}`);
      info = `${e.status} ${e.message.slice(0, 160)} ${v.join(" | ")}`;
    } catch {}
    return `❌ HTTP ${res.status} ${info}`;
  }
  const d = JSON.parse(t);
  const txt = (d.candidates?.[0]?.content?.parts ?? []).map((p) => p.text || "").join("").trim();
  const g = d.candidates?.[0]?.groundingMetadata;
  return `✅ ${grounded ? (g ? `有搜尋（${g.webSearchQueries?.length ?? 0} 次查詢）` : "⚠ 回應無搜尋紀錄") : "OK"}：${txt.slice(0, 80)}`;
}

for (const m of pick) {
  console.log(`\n[${m}]`);
  console.log("  不搜尋：", await call(m, false));
  console.log("  搜尋　：", await call(m, true));
}
