#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

interface CaseMeta {
  id: string;
  title: string;
  category?: string;
  expectedVerdict: "bug" | "clean";
  bugTarget?: string;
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
  category?: string;
  expectedVerdict?: "bug" | "clean";
  grade: "TP" | "FN" | "TN" | "FP" | "ERROR";
  verdictOnlyGrade?: "TP" | "FN" | "TN" | "FP" | "ERROR";
  durationMs: number;
  outputTokens: number;
  toolCalls: number;
  configVerified?: boolean;
  detail: string;
}

interface ResultsPayload {
  suite?: string;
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

function shortCaseCode(caseId: string): string {
  const parts = caseId.split("_");
  if (parts[0] === "V2" && parts[1]) {
    return parts[1];
  }
  return parts[0] ?? caseId;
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
  const maxValue = Math.max(1, ...summaries.map((item) => item[metricKey]));
  const rows = summaries
    .map((item) => {
      const ratio = Math.max(0.02, item[metricKey] / maxValue);
      const barColor = item.model.includes("neon")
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
const outputPath = resolve(args[1] ?? "./critic-eval-report.html");
const payload = JSON.parse(readFileSync(inputPath, "utf8")) as ResultsPayload;
const suiteLabel = (payload.suite ?? "v1").toUpperCase();
const bugCaseCount = payload.cases.filter((entry) => entry.expectedVerdict === "bug").length;
const cleanCaseCount = payload.cases.filter((entry) => entry.expectedVerdict === "clean").length;

const sortedSummaries = [...payload.summaries].sort((left, right) => {
  if (left.model !== right.model) return left.model.localeCompare(right.model);
  if (left.mode !== right.mode) return left.mode.localeCompare(right.mode);
  const order = ["low", "medium", "high"];
  return order.indexOf(left.effort) - order.indexOf(right.effort);
});

const bestF1 = [...sortedSummaries].sort(
  (left, right) => right.f1 - left.f1 || left.avgDurationMs - right.avgDurationMs,
)[0];
const bestSpeed =
  [...sortedSummaries]
    .filter((item) => item.f1 >= 0.8)
    .sort((left, right) => left.avgDurationMs - right.avgDurationMs)[0] ?? bestF1;
const totalFp = sortedSummaries.reduce((sum, item) => sum + item.fp, 0);
const totalCleanTrials = sortedSummaries.reduce((sum, item) => sum + item.fp + item.tn, 0);
const staticSummaries = sortedSummaries.filter((item) => item.mode === "static");
const toolsSummaries = sortedSummaries.filter((item) => item.mode === "tools");
const staticAvgF1 =
  staticSummaries.reduce((sum, item) => sum + item.f1, 0) / Math.max(1, staticSummaries.length);
const toolsAvgF1 =
  toolsSummaries.reduce((sum, item) => sum + item.f1, 0) / Math.max(1, toolsSummaries.length);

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

const categoryOrder = Array.from(
  new Set(payload.cases.map((entry) => entry.category ?? "general")),
);
const categoryRows = categoryOrder
  .map((category) => {
    const matchingCases = new Set(
      payload.cases
        .filter((entry) => (entry.category ?? "general") === category)
        .map((entry) => entry.id),
    );
    const matchingRecords = payload.records.filter((record) => matchingCases.has(record.caseId));
    const correct = matchingRecords.filter(
      (record) => record.grade === "TP" || record.grade === "TN",
    ).length;
    const verdictCorrect = matchingRecords.filter((record) => {
      const vg = record.verdictOnlyGrade ?? record.grade;
      return vg === "TP" || vg === "TN";
    }).length;
    const errors = matchingRecords.filter((record) => record.grade === "ERROR").length;
    const total = Math.max(1, matchingRecords.length);
    return `
      <tr>
        <td><strong>${escapeHtml(category)}</strong></td>
        <td>${matchingCases.size}</td>
        <td>${matchingRecords.length}</td>
        <td>${correct}/${matchingRecords.length} (${percent(correct / total)})</td>
        <td>${verdictCorrect}/${matchingRecords.length} (${percent(verdictCorrect / total)})</td>
        <td>${errors}</td>
      </tr>
    `;
  })
  .join("");

const caseDifficultyRows = payload.cases
  .map((entry) => {
    const records = payload.records.filter((record) => record.caseId === entry.id);
    const strictPass = records.filter(
      (record) => record.grade === "TP" || record.grade === "TN",
    ).length;
    const verdictPass = records.filter((record) => {
      const vg = record.verdictOnlyGrade ?? record.grade;
      return vg === "TP" || vg === "TN";
    }).length;
    const errors = records.filter((record) => record.grade === "ERROR").length;
    const avgSec =
      records.reduce((sum, record) => sum + record.durationMs, 0) /
      Math.max(1, records.length) /
      1000;
    return `
      <tr>
        <td><strong>${escapeHtml(entry.id)}</strong></td>
        <td>${escapeHtml(entry.category ?? "general")}</td>
        <td>${entry.expectedVerdict === "bug" ? "BUG" : "CLEAN"}</td>
        <td>${strictPass}/${records.length} (${percent(strictPass / Math.max(1, records.length))})</td>
        <td>${verdictPass}/${records.length} (${percent(verdictPass / Math.max(1, records.length))})</td>
        <td>${errors}</td>
        <td>${avgSec.toFixed(1)}s</td>
      </tr>
    `;
  })
  .join("");

const heatmapHeader = payload.cases
  .map(
    (entry) =>
      `<th title="${escapeHtml(entry.title)}">${escapeHtml(shortCaseCode(entry.id))}<br><small>${entry.expectedVerdict === "bug" ? "BUG" : "OK"}</small></th>`,
  )
  .join("");

const heatmapRows = sortedSummaries
  .map((item) => {
    const label = `${item.model.replace("gemini-4-", "").replace("gemini-", "")} / ${item.mode} / ${item.effort}`;
    const cells = payload.cases
      .map((entry) => {
        const record = lookup.get(`${item.model}|${item.mode}|${item.effort}|${entry.id}`);
        const grade = record?.grade ?? "ERROR";
        const verdictTag =
          record?.verdictOnlyGrade && record.verdictOnlyGrade !== grade
            ? ` (v:${record.verdictOnlyGrade})`
            : "";
        const tooltip = record
          ? `${entry.id}: ${grade}${verdictTag} (${(record.durationMs / 1000).toFixed(1)}s, ${record.outputTokens}out, tools=${record.toolCalls}) ${record.detail}`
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
<title>Batten Critic Evaluation (${escapeHtml(suiteLabel)})</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; margin: 0; padding: 28px; background: #f8fafc; color: #0f172a; }
  .wrap { max-width: 1240px; margin: 0 auto; }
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
  .legend { display: flex; gap: 16px; font-size: 12px; color: #475569; margin-bottom: 10px; flex-wrap: wrap; }
  .swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; vertical-align: middle; margin-right: 4px; }
  @media (max-width: 900px) { .cards, .charts { grid-template-columns: 1fr; } .bar-row { grid-template-columns: 150px 1fr 64px; } }
</style>
</head>
<body>
<div class="wrap">
  <h1>Batten Critic Evaluation (${escapeHtml(suiteLabel)})</h1>
  <p class="sub">${payload.totalTrials} trial (${bugCaseCount} bug case + ${cleanCaseCount} clean control), chấm tự động bằng oracle. Xuất lúc ${escapeHtml(payload.generatedAt)}.</p>

  <div class="cards">
    <div class="card">
      <div class="card-title">Strict F1 cao nhất</div>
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
    <h2>Bảng tổng hợp ${sortedSummaries.length} cấu hình</h2>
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

  <div class="charts">
    <section class="panel">
      <h2>Theo nhóm lỗi (Category)</h2>
      <table>
        <thead>
          <tr><th>Category</th><th>Cases</th><th>Trials</th><th>Strict Pass</th><th>Verdict Pass</th><th>ERR</th></tr>
        </thead>
        <tbody>${categoryRows}</tbody>
      </table>
    </section>

    <section class="panel">
      <h2>Độ khó từng case</h2>
      <table>
        <thead>
          <tr><th>Case ID</th><th>Group</th><th>Loại</th><th>Strict Pass</th><th>Verdict Pass</th><th>ERR</th><th>Avg Time</th></tr>
        </thead>
        <tbody>${caseDifficultyRows}</tbody>
      </table>
    </section>
  </div>

  <section class="panel">
    <h2>Heatmap ${payload.cases.length} case (rê chuột xem chi tiết)</h2>
    <div class="legend">
      <span><span class="swatch" style="background:#dcfce7"></span>TP / TN (Đúng)</span>
      <span><span class="swatch" style="background:#fee2e2"></span>FP (Báo nhầm)</span>
      <span><span class="swatch" style="background:#ffedd5"></span>FN (Bỏ sót / trigger lỗi)</span>
      <span><span class="swatch" style="background:#e5e7eb"></span>ERR (Timeout / JSON / Config lỗi)</span>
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
