#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

interface CaseMeta {
  id: string;
  title: string;
  expectedVerdict: "bug" | "clean";
}

interface ArmSummary {
  model: string;
  mode: "static" | "tools";
  effort: string;
  tp: number;
  fn: number;
  tn: number;
  fp: number;
  errorCount: number;
  precision: number;
  recall: number;
  f1: number;
  verdictF1: number;
  accuracy: number;
  avgDurationMs: number;
  avgOutputTokens: number;
  totalOutputTokens: number;
  avgToolCalls: number;
}

interface TrialRecord {
  model: string;
  mode: "static" | "tools";
  effort: string;
  caseId: string;
  grade: "TP" | "FN" | "TN" | "FP" | "ERROR";
  durationMs: number;
  outputTokens: number;
  toolCalls: number;
  detail: string;
}

interface ResultsPayload {
  generatedAt: string;
  totalTrials: number;
  cases: CaseMeta[];
  summaries: ArmSummary[];
  records: TrialRecord[];
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function cellColor(grade: string): string {
  if (grade === "TP" || grade === "TN") return "#dcfce7";
  if (grade === "FP") return "#fee2e2";
  if (grade === "FN") return "#ffedd5";
  return "#e5e7eb";
}

function cellTextColor(grade: string): string {
  if (grade === "TP" || grade === "TN") return "#166534";
  if (grade === "FP") return "#991b1b";
  if (grade === "FN") return "#9a3412";
  return "#374151";
}

function renderBarChart(
  title: string,
  summaries: ArmSummary[],
  metricKey: "f1" | "avgDurationMs" | "avgOutputTokens",
  formatter: (value: number) => string,
): string {
  const maxValue = Math.max(
    metricKey === "f1" ? 1 : 1,
    ...summaries.map((item) => item[metricKey]),
  );
  const rows = summaries
    .map((item) => {
      const ratio = Math.max(0.02, item[metricKey] / maxValue);
      const barColor =
        item.model.includes("neon")
          ? item.mode === "tools"
            ? "#2563eb"
            : "#60a5fa"
          : item.mode === "tools"
            ? "#059669"
            : "#34d399";
      const label = `${item.model.replace("gemini-4-", "").replace("gemini-", "")} / ${item.mode} / ${item.effort}`;
      return `
        <div class="bar-row">
          <div class="bar-label">${escapeHtml(label)}</div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${(ratio * 100).toFixed(1)}%;background:${barColor}"></div>
          </div>
          <div class="bar-value">${escapeHtml(formatter(item[metricKey]))}</div>
        </div>
      `;
    })
    .join("");
  return `<section class="panel"><h2>${escapeHtml(title)}</h2>${rows}</section>`;
}

const args = process.argv.slice(2);
const inputPath = resolve(args[0] ?? "./results.json");
const outputPath = resolve(args[1] ?? "./critic-effort-benchmark.html");
const payload = JSON.parse(readFileSync(inputPath, "utf8")) as ResultsPayload;

const sortedSummaries = [...payload.summaries].sort((left, right) => {
  if (left.model !== right.model) return left.model.localeCompare(right.model);
  if (left.mode !== right.mode) return left.mode.localeCompare(right.mode);
  const order = ["low", "medium", "high"];
  return order.indexOf(left.effort) - order.indexOf(right.effort);
});

const bestF1 = [...sortedSummaries].sort(
  (left, right) => right.f1 - left.f1 || left.avgDurationMs - right.avgDurationMs,
)[0];
const bestSpeed = [...sortedSummaries]
  .filter((item) => item.f1 >= 0.8)
  .sort((left, right) => left.avgDurationMs - right.avgDurationMs)[0] ?? bestF1;
const totalFp = sortedSummaries.reduce((sum, item) => sum + item.fp, 0);
const totalCleanTrials = sortedSummaries.reduce((sum, item) => sum + item.fp + item.tn, 0);
const staticAvgF1 =
  sortedSummaries.filter((item) => item.mode === "static").reduce((sum, item) => sum + item.f1, 0) /
  Math.max(1, sortedSummaries.filter((item) => item.mode === "static").length);
const toolsAvgF1 =
  sortedSummaries.filter((item) => item.mode === "tools").reduce((sum, item) => sum + item.f1, 0) /
  Math.max(1, sortedSummaries.filter((item) => item.mode === "tools").length);

const lookup = new Map<string, TrialRecord>();
for (const record of payload.records) {
  lookup.set(`${record.model}|${record.mode}|${record.effort}|${record.caseId}`, record);
}

const tableRows = sortedSummaries
  .map(
    (item) => `
      <tr>
        <td><strong>${escapeHtml(item.model)}</strong></td>
        <td>${escapeHtml(item.mode)}</td>
        <td>${escapeHtml(item.effort)}</td>
        <td>${item.tp}</td>
        <td>${item.fp}</td>
        <td>${item.tn}</td>
        <td>${item.fn}</td>
        <td>${item.errorCount}</td>
        <td>${percent(item.precision)}</td>
        <td>${percent(item.recall)}</td>
        <td><strong>${percent(item.f1)}</strong></td>
        <td>${percent(item.verdictF1)}</td>
        <td>${(item.avgDurationMs / 1000).toFixed(1)}s</td>
        <td>${item.avgOutputTokens}</td>
        <td>${item.avgToolCalls}</td>
      </tr>
    `,
  )
  .join("");

const heatmapHeader = payload.cases
  .map(
    (entry) =>
      `<th title="${escapeHtml(entry.title)}">${escapeHtml(entry.id.split("_")[0] ?? entry.id)}<br><small>${entry.expectedVerdict === "bug" ? "BUG" : "OK"}</small></th>`,
  )
  .join("");

const heatmapRows = sortedSummaries
  .map((item) => {
    const label = `${item.model.replace("gemini-4-", "").replace("gemini-", "")} / ${item.mode} / ${item.effort}`;
    const cells = payload.cases
      .map((entry) => {
        const record = lookup.get(`${item.model}|${item.mode}|${item.effort}|${entry.id}`);
        const grade = record?.grade ?? "ERROR";
        const tooltip = record
          ? `${entry.id}: ${grade} (${(record.durationMs / 1000).toFixed(1)}s, ${record.outputTokens}out) ${record.detail}`
          : "missing";
        return `<td class="heat-cell" style="background:${cellColor(grade)};color:${cellTextColor(grade)}" title="${escapeHtml(tooltip)}">${grade === "ERROR" ? "ERR" : grade}</td>`;
      })
      .join("");
    return `<tr><td class="heat-label">${escapeHtml(label)}</td>${cells}</tr>`;
  })
  .join("");

const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Batten Differential Mutation Critic Benchmark</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; padding: 28px; background: #f8fafc; color: #0f172a; }
  .wrap { max-width: 1180px; margin: 0 auto; }
  h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: -0.02em; }
  .sub { margin: 0 0 22px; color: #475569; font-size: 14px; }
  .cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-bottom: 22px; }
  .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; }
  .card-title { font-size: 12px; color: #64748b; margin-bottom: 6px; }
  .card-value { font-size: 22px; font-weight: 700; margin-bottom: 4px; }
  .card-note { font-size: 12px; color: #475569; }
  .panel { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; margin-bottom: 18px; overflow-x: auto; }
  h2 { margin: 0 0 14px; font-size: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 8px 10px; text-align: left; }
  th { font-size: 12px; color: #475569; background: #f1f5f9; }
  tr:nth-child(even) td { background: #f8fafc; }
  .bar-row { display: grid; grid-template-columns: 220px 1fr 78px; align-items: center; gap: 12px; margin-bottom: 9px; font-size: 13px; }
  .bar-track { height: 18px; background: #e2e8f0; border-radius: 6px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 6px; }
  .bar-value { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
  .heat-cell { text-align: center; font-weight: 700; font-size: 12px; border-radius: 4px; }
  .heat-label { white-space: nowrap; font-weight: 600; font-size: 12px; }
  .charts { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .legend { display: flex; gap: 16px; font-size: 12px; color: #475569; margin-bottom: 10px; }
  .swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; vertical-align: middle; margin-right: 4px; }
  @media (max-width: 900px) { .cards, .charts { grid-template-columns: 1fr; } .bar-row { grid-template-columns: 150px 1fr 64px; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>Batten Differential Mutation Critic Benchmark</h1>
  <p class="sub">${payload.totalTrials} lượt chạy tuần tự (6 mutant 1 dòng + 4 hàm sạch đối chứng), chấm tự động bằng oracle (không chấm bằng mắt). Xuất lúc ${escapeHtml(payload.generatedAt)}.</p>

  <div class="cards">
    <div class="card">
      <div class="card-title">F1 cao nhất</div>
      <div class="card-value">${bestF1 ? percent(bestF1.f1) : "N/A"}</div>
      <div class="card-note">${bestF1 ? escapeHtml(`${bestF1.model} / ${bestF1.mode} / ${bestF1.effort}`) : ""}</div>
    </div>
    <div class="card">
      <div class="card-title">Nhanh nhất (F1 &ge; 80%)</div>
      <div class="card-value">${bestSpeed ? `${(bestSpeed.avgDurationMs / 1000).toFixed(1)}s` : "N/A"}</div>
      <div class="card-note">${bestSpeed ? escapeHtml(`${bestSpeed.model} / ${bestSpeed.mode} / ${bestSpeed.effort}`) : ""}</div>
    </div>
    <div class="card">
      <div class="card-title">Tỉ lệ báo nhầm (FP)</div>
      <div class="card-value">${totalFp}/${totalCleanTrials}</div>
      <div class="card-note">Trên toàn bộ lượt chạy control sạch</div>
    </div>
    <div class="card">
      <div class="card-title">Tools vs Static (F1 TB)</div>
      <div class="card-value">${percent(toolsAvgF1)} vs ${percent(staticAvgF1)}</div>
      <div class="card-note">Chênh lệch ${toolsAvgF1 >= staticAvgF1 ? "+" : ""}${Math.round((toolsAvgF1 - staticAvgF1) * 100)}% khi mở tool chạy thử</div>
    </div>
  </div>

  <div class="charts">
    ${renderBarChart("Strict Oracle F1 (cao hơn tốt hơn)", sortedSummaries, "f1", percent)}
    ${renderBarChart("Thời gian trung bình / case (thấp hơn nhanh hơn)", sortedSummaries, "avgDurationMs", (value) => `${(value / 1000).toFixed(1)}s`)}
  </div>
  ${renderBarChart("Output tokens trung bình / case", sortedSummaries, "avgOutputTokens", (value) => `${value} tok`)}

  <section class="panel">
    <h2>Bảng tổng hợp 12 cấu hình</h2>
    <table>
      <thead>
        <tr>
          <th>Model</th><th>Mode</th><th>Effort</th>
          <th>TP</th><th>FP</th><th>TN</th><th>FN</th><th>ERR</th>
          <th>Precision</th><th>Recall</th><th>Strict F1</th><th>Verdict F1</th>
          <th>Avg Time</th><th>Avg Out</th><th>Tools/case</th>
        </tr>
      </thead>
      <tbody>${tableRows}</tbody>
    </table>
  </section>

  <section class="panel">
    <h2>Heatmap 10 case (rê chuột xem chi tiết)</h2>
    <div class="legend">
      <span><span class="swatch" style="background:#dcfce7"></span>TP / TN (Đúng)</span>
      <span><span class="swatch" style="background:#fee2e2"></span>FP (Báo nhầm)</span>
      <span><span class="swatch" style="background:#ffedd5"></span>FN (Bỏ sót / trigger lỗi)</span>
      <span><span class="swatch" style="background:#e5e7eb"></span>ERR (Timeout / JSON lỗi)</span>
    </div>
    <table>
      <thead><tr><th>Cấu hình</th>${heatmapHeader}</tr></thead>
      <tbody>${heatmapRows}</tbody>
    </table>
  </section>
</div>
</body>
</html>`;

writeFileSync(outputPath, html, "utf8");
console.log(`Rendered report to ${outputPath}`);
