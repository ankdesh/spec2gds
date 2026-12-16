/** Pure zero-JS static HTML report generator for the AI Assistant capability suite. */
import {
  CATEGORY_LABELS,
  TRIAGE_BUCKET_LABELS,
  type CapabilityRunResult,
  type CapabilityRunStatus,
  type CapabilitySuiteSummary,
  type TriageBucket,
} from "./types.js";

const STATUS_LABELS: Record<CapabilityRunStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  unverified: "Not run",
};

/** Escape untrusted text strictly so rendered HTML contains zero executable markup. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Remove ambient secret environment values and query token parameters from serialized reports. */
export function redactSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let out = text;
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= 4 && /(?:KEY|TOKEN|SECRET|PASSWORD)/i.test(name)) {
      out = out.replaceAll(value, "[REDACTED]");
    }
  }
  out = out.replace(/([?&](?:token|access_token|api_key|key|auth)=)[^&\s"'<>]+/gi, "$1[REDACTED]");
  return out;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return "< 1s";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

function overallBadge(summary: CapabilitySuiteSummary): { css: string; label: string } {
  if (summary.catalogOnly) return { css: "unverified", label: "Catalogue Reference (Not Run)" };
  if (summary.totals.failedRuns > 0) return { css: "failed", label: "Failed" };
  if (summary.totals.unverifiedRuns > 0) return { css: "incomplete", label: "Incomplete" };
  return { css: "passed", label: "Passed" };
}

function renderDeltaBadge(delta: CapabilityRunResult["baselineDelta"]): string {
  if (!delta) return "";
  const map: Record<NonNullable<CapabilityRunResult["baselineDelta"]>, { css: string; label: string }> = {
    new_failure: { css: "badge-fail", label: "Regression (Passed -> Failed)" },
    fixed: { css: "badge-pass", label: "Fixed since baseline" },
    unchanged_fail: { css: "badge-warn", label: "Still failing" },
    unchanged_pass: { css: "badge-muted", label: "Still passing" },
    new_case: { css: "badge-info", label: "New in suite" },
  };
  const info = map[delta];
  return `<span class="badge ${info.css}">${escapeHtml(info.label)}</span>`;
}

function renderCaseRow(item: CapabilityRunResult): string {
  const meta = item.caseMeta;
  const statusCss = item.status === "passed" ? "passed" : item.status === "failed" ? "failed" : "unverified";
  const driftBadge =
    item.expectationStatus === "drift_suspected"
      ? `<span class="badge badge-drift">Drift suspected</span>`
      : "";
  const cuesHtml =
    item.failureCuesDetected.length > 0
      ? `<div class="tag-row">${item.failureCuesDetected
          .map((c) => `<span class="badge badge-cue">${escapeHtml(c)}</span>`)
          .join("")}</div>`
      : "";
  const contractsHtml = meta.contract_refs
    .map((ref) => `<span class="badge badge-ref">${escapeHtml(ref)}</span>`)
    .join(" ");
  const codeRefsHtml = meta.code_refs
    .map((ref) => `<code>${escapeHtml(ref)}</code>`)
    .join("<br>");

  const evidenceLinks =
    item.evidenceFiles.length > 0
      ? `<ul>${item.evidenceFiles
          .map((rel) => `<li><code>${escapeHtml(rel)}</code></li>`)
          .join("")}</ul>`
      : "<p class=\"muted\">No case evidence artifacts captured.</p>";

  const telemetryLine = item.telemetry.available
    ? `${item.telemetry.totalSteps} steps · ${item.telemetry.totalInputTokens} in / ${item.telemetry.totalOutputTokens} out tokens · ${formatDuration(item.durationMs)}`
    : `${formatDuration(item.durationMs)}`;

  const errorBlock = item.error
    ? `<div class="err-box">${escapeHtml(item.error)}</div>`
    : "";

  const repeatBadge = item.repeatCount > 1 ? ` <span class="badge badge-muted">r${item.repeatIndex}/${item.repeatCount}</span>` : "";

  return `<tr id="case-${escapeHtml(item.caseId)}">
  <td>
    <div class="case-id"><strong>${escapeHtml(item.caseId)}</strong>${repeatBadge}</div>
    <div class="tag-row">
      <span class="badge badge-track">${escapeHtml(item.track.toUpperCase())}</span>
      <span class="badge badge-domain">${escapeHtml(item.domain)}</span>
      <span class="badge badge-muted">${escapeHtml(item.mode === "one_shot" ? "One-shot" : "Integration")}</span>
    </div>
    <div class="tag-row">${contractsHtml}</div>
  </td>
  <td>
    <div><span class="status ${statusCss}">${escapeHtml(STATUS_LABELS[item.status])}</span></div>
    <div class="tag-row">${driftBadge} ${renderDeltaBadge(item.baselineDelta)}</div>
    <div class="muted small">${escapeHtml(TRIAGE_BUCKET_LABELS[item.triageBucket])}</div>
  </td>
  <td>
    <div>${escapeHtml(meta.what_it_tests)}</div>
    <details>
      <summary>Prompt &amp; setup (${escapeHtml(meta.starting_state)} / ${escapeHtml(meta.policy)})</summary>
      <p class="pre-wrap">${escapeHtml(meta.prompt)}</p>
      ${meta.sample_spec ? `<p class="small muted">Fixture: <code>${escapeHtml(meta.sample_spec)}</code></p>` : ""}
    </details>
  </td>
  <td>${escapeHtml(meta.expected_behavior)}</td>
  <td>
    <div>${escapeHtml(item.actualOutcomeSummary)}</div>
    ${item.firstFailureStage ? `<div class="small"><strong>Stage:</strong> ${escapeHtml(item.firstFailureStage)}</div>` : ""}
    ${cuesHtml}
    ${errorBlock}
    <div class="small muted">${escapeHtml(telemetryLine)}</div>
  </td>
  <td>${escapeHtml(item.triageSummary)}</td>
  <td>
    <div>${escapeHtml(meta.debugging_hints)}</div>
    <details>
      <summary>Code refs, re-evaluation &amp; evidence</summary>
      <p class="small"><strong>Re-evaluate if:</strong> ${escapeHtml(meta.reevaluation_trigger)}</p>
      <p class="small"><strong>Code refs:</strong><br>${codeRefsHtml}</p>
      <p class="small"><strong>Evidence dir:</strong> <code>${escapeHtml(item.evidenceDir)}</code></p>
      ${item.sessionIds.length > 0 ? `<p class="small"><strong>Sessions:</strong> <code>${escapeHtml(item.sessionIds.join(", "))}</code></p>` : ""}
      ${evidenceLinks}
    </details>
  </td>
</tr>`;
}

/** Render a standalone, zero-JS static HTML report summarizing capability expectations and outcomes. */
export function renderCapabilityHtmlReport(summary: CapabilitySuiteSummary): string {
  const badge = overallBadge(summary);
  const { totals, aggregateMetrics } = summary;
  const passPct = totals.passedRuns + totals.failedRuns > 0 ? `${(aggregateMetrics.passRate * 100).toFixed(1)}%` : "—";

  const categoryRows = aggregateMetrics.categoryBreakdown
    .map((cat) => {
      const pct = cat.total > 0 ? Math.round((cat.passed / cat.total) * 100) : 0;
      const failPct = cat.total > 0 ? Math.round((cat.failed / cat.total) * 100) : 0;
      return `<tr>
        <td><a href="#cat-${escapeHtml(cat.category)}">${escapeHtml(cat.label)}</a></td>
        <td>${cat.total}</td>
        <td class="num-pass">${cat.passed}</td>
        <td class="num-fail">${cat.failed}</td>
        <td>${cat.unverified}</td>
        <td>${cat.driftFlagged}</td>
        <td>
          <div class="bar" aria-label="${pct}% passed">
            <span class="bar-pass" style="width:${pct}%"></span>
            <span class="bar-fail" style="width:${failPct}%"></span>
          </div>
        </td>
      </tr>`;
    })
    .join("");

  const cueRows = Object.entries(aggregateMetrics.cueCounts)
    .sort(([, a], [, b]) => b - a)
    .map(([cue, count]) => `<tr><td><code>${escapeHtml(cue)}</code></td><td>${count}</td></tr>`)
    .join("");

  const triageRows = (Object.entries(aggregateMetrics.triageBucketCounts) as Array<[TriageBucket, number]>)
    .filter(([, count]) => count > 0)
    .map(([bucket, count]) => `<tr><td>${escapeHtml(TRIAGE_BUCKET_LABELS[bucket])}</td><td>${count}</td></tr>`)
    .join("");

  const attentionItems = summary.results.filter(
    (r) => r.status === "failed" || r.expectationStatus === "drift_suspected",
  );
  const attentionRows = attentionItems
    .map(
      (r) => `<tr>
      <td><a href="#case-${escapeHtml(r.caseId)}"><strong>${escapeHtml(r.caseId)}</strong></a></td>
      <td><span class="status ${r.status === "failed" ? "failed" : r.status === "passed" ? "passed" : "unverified"}">${escapeHtml(STATUS_LABELS[r.status])}</span></td>
      <td>${r.expectationStatus === "drift_suspected" ? '<span class="badge badge-drift">Drift suspected</span>' : escapeHtml(TRIAGE_BUCKET_LABELS[r.triageBucket])}</td>
      <td>${escapeHtml(r.caseMeta.what_it_tests)}</td>
      <td>${escapeHtml(r.triageSummary)}</td>
    </tr>`,
    )
    .join("");

  const jumpLinks = aggregateMetrics.categoryBreakdown
    .map((cat) => `<a class="jump-pill" href="#cat-${escapeHtml(cat.category)}">${escapeHtml(cat.category)} (${cat.total})</a>`)
    .join(" ");

  const groupedSections = aggregateMetrics.categoryBreakdown
    .map((cat) => {
      const rows = summary.results
        .filter((r) => r.category === cat.category)
        .map(renderCaseRow)
        .join("");
      return `<section id="cat-${escapeHtml(cat.category)}" class="cat-section">
        <h2>${escapeHtml(cat.label)} <span class="muted small">(${cat.passed} passed / ${cat.failed} failed / ${cat.unverified} not run)</span></h2>
        <div class="table-scroll">
          <table class="cap-table">
            <thead>
              <tr>
                <th scope="col">ID &amp; Area</th>
                <th scope="col">Status &amp; Triage</th>
                <th scope="col">What It Was Supposed to Test</th>
                <th scope="col">Expected Behavior</th>
                <th scope="col">Actual Outcome &amp; Stage</th>
                <th scope="col">What Failure Means</th>
                <th scope="col">Debug &amp; Re-evaluation</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
    })
    .join("\n");

  const rawHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AI Assistant Capability &amp; Integration Report · spec2hw</title>
  <style>
    :root { color-scheme: light; font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #16222f; background: #f3f6f9; }
    body { margin: 0; padding: 24px 16px; }
    main { max-width: 1500px; margin: auto; background: #ffffff; padding: 28px; border: 1px solid #dce3ea; border-radius: 12px; }
    .brand { margin: 0 0 4px; color: #486277; font-weight: 650; letter-spacing: 0.02em; }
    h1 { margin: 0 0 12px; font-size: 26px; }
    h2 { margin: 28px 0 10px; font-size: 18px; border-bottom: 1px solid #e6ebf0; padding-bottom: 6px; }
    h3 { margin: 16px 0 8px; font-size: 15px; }
    p, li { line-height: 1.5; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f2f5f8; padding: 1px 4px; border-radius: 4px; word-break: break-word; }
    .meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin: 16px 0; }
    .meta-card { background: #f7f9fb; border: 1px solid #e2e8ef; border-radius: 8px; padding: 10px 12px; }
    .meta-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #54697d; }
    .meta-value { font-size: 15px; font-weight: 600; margin-top: 2px; word-break: break-word; }
    .jump-bar { display: flex; flex-wrap: wrap; gap: 6px; margin: 14px 0 20px; padding: 10px; background: #f7f9fb; border: 1px solid #e2e8ef; border-radius: 8px; }
    .jump-pill { display: inline-block; padding: 3px 9px; border-radius: 14px; background: #e8eef4; color: #1e3b57; font-size: 12px; text-decoration: none; font-weight: 550; }
    .jump-pill:hover { background: #d5e2ef; }
    .summary-grid { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 16px; align-items: start; }
    .table-scroll { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
    th, td { padding: 10px 10px; border-bottom: 1px solid #e3e8ee; vertical-align: top; }
    thead th { background: #edf2f7; color: #2d4256; position: sticky; top: 0; z-index: 1; }
    .cap-table { min-width: 1180px; }
    .cap-table th:nth-child(1) { width: 11%; }
    .cap-table th:nth-child(2) { width: 11%; }
    .cap-table th:nth-child(3) { width: 17%; }
    .cap-table th:nth-child(4) { width: 15%; }
    .cap-table th:nth-child(5) { width: 15%; }
    .cap-table th:nth-child(6) { width: 16%; }
    .cap-table th:nth-child(7) { width: 15%; }
    .status { display: inline-block; padding: 3px 10px; border-radius: 16px; font-weight: 650; font-size: 12px; white-space: nowrap; }
    .passed { color: #175d36; background: #e6f5ec; }
    .failed { color: #912432; background: #fdecee; }
    .unverified, .incomplete { color: #77510c; background: #fff2d7; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 6px; font-size: 11px; font-weight: 600; margin: 2px 2px 0 0; }
    .badge-track { background: #e6effa; color: #1d4e89; }
    .badge-domain { background: #ece8f8; color: #473282; }
    .badge-ref { background: #eef2f6; color: #364b60; }
    .badge-cue { background: #fde8e8; color: #8c1d2b; }
    .badge-drift { background: #fff0d1; color: #7d4e00; border: 1px solid #e6c278; }
    .badge-fail { background: #fdecee; color: #912432; }
    .badge-pass { background: #e6f5ec; color: #175d36; }
    .badge-warn { background: #fff2d7; color: #77510c; }
    .badge-info { background: #e6effa; color: #1d4e89; }
    .badge-muted { background: #f1f4f7; color: #4e6174; }
    .tag-row { margin-top: 4px; }
    .small { font-size: 12px; }
    .muted { color: #54697d; }
    .pre-wrap { white-space: pre-wrap; font-size: 12px; background: #f7f9fb; padding: 6px 8px; border-radius: 6px; border: 1px solid #e6ebf0; }
    .err-box { margin-top: 6px; padding: 6px 8px; background: #fff5f6; border-left: 3px solid #b42336; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
    .bar { width: 110px; height: 10px; background: #e8edf2; border-radius: 6px; overflow: hidden; display: flex; }
    .bar-pass { background: #268452; display: block; height: 100%; }
    .bar-fail { background: #c23346; display: block; height: 100%; }
    .num-pass { color: #175d36; font-weight: 650; }
    .num-fail { color: #912432; font-weight: 650; }
    details { margin-top: 6px; }
    summary { cursor: pointer; color: #245581; font-size: 12px; font-weight: 600; }
    footer { margin-top: 28px; color: #54697d; font-size: 13px; border-top: 1px solid #e6ebf0; padding-top: 12px; }
    @media (max-width: 960px) { .summary-grid { grid-template-columns: 1fr; } }
    @media print { body { background: white; padding: 0; } main { border: 0; padding: 0; } .jump-bar { display: none; } }
  </style>
</head>
<body>
<main>
  <p class="brand">spec2hw · AI Assistant Capability &amp; Integration Reference Suite</p>
  <h1>Capability Evaluation &amp; Triage Report</h1>
  <p><span class="status ${badge.css}">${escapeHtml(badge.label)}</span></p>

  <section id="summary" class="meta-grid" aria-label="Run metadata">
    <div class="meta-card"><div class="meta-label">Provider / Model</div><div class="meta-value">${escapeHtml(summary.provider)} / ${escapeHtml(summary.model)}</div></div>
    <div class="meta-card"><div class="meta-label">Location / Endpoint</div><div class="meta-value">${escapeHtml(summary.locationLabel)}</div></div>
    <div class="meta-card"><div class="meta-label">Preset &amp; Limits</div><div class="meta-value">${escapeHtml(summary.preset)} · ${summary.limits.maxStepsPerTurn} steps · ${summary.limits.maxOutputTokens} max tokens</div></div>
    <div class="meta-card"><div class="meta-label">Totals (Pass / Fail / Not Run)</div><div class="meta-value">${totals.passedRuns} / ${totals.failedRuns} / ${totals.unverifiedRuns} (${passPct})</div></div>
    <div class="meta-card"><div class="meta-label">Drift Flagged Cases</div><div class="meta-value">${totals.driftFlaggedRuns}</div></div>
    <div class="meta-card"><div class="meta-label">Total Time &amp; Tokens</div><div class="meta-value">${escapeHtml(formatDuration(aggregateMetrics.totalDurationMs))} · ${aggregateMetrics.totalInputTokens} in / ${aggregateMetrics.totalOutputTokens} out</div></div>
    <div class="meta-card"><div class="meta-label">Revision</div><div class="meta-value">${escapeHtml(summary.gitRevision)}${summary.gitDirty ? " (dirty)" : ""}</div></div>
    <div class="meta-card"><div class="meta-label">Generated At</div><div class="meta-value">${escapeHtml(summary.generatedAt)}</div></div>
  </section>

  <nav class="jump-bar" aria-label="Category quick jump">
    <a class="jump-pill" href="#summary">Summary</a>
    ${attentionItems.length > 0 ? '<a class="jump-pill" href="#triage-focus">Failures &amp; Drift</a>' : ""}
    <a class="jump-pill" href="#category-breakdown">Categories</a>
    ${jumpLinks}
  </nav>

  <section id="category-breakdown" class="summary-grid">
    <div class="table-scroll">
      <h3>Breakdown by Category</h3>
      <table>
        <thead><tr><th>Category</th><th>Total</th><th>Pass</th><th>Fail</th><th>Not run</th><th>Drift</th><th>Rate</th></tr></thead>
        <tbody>${categoryRows}</tbody>
      </table>
    </div>
    <div class="table-scroll">
      <h3>Failure Cues</h3>
      <table>
        <thead><tr><th>Cue</th><th>Count</th></tr></thead>
        <tbody>${cueRows || '<tr><td colspan="2" class="muted">None detected</td></tr>'}</tbody>
      </table>
    </div>
    <div class="table-scroll">
      <h3>Triage Buckets</h3>
      <table>
        <thead><tr><th>Bucket</th><th>Count</th></tr></thead>
        <tbody>${triageRows || '<tr><td colspan="2" class="muted">None</td></tr>'}</tbody>
      </table>
    </div>
  </section>

  ${
    attentionItems.length > 0
      ? `<section id="triage-focus">
    <h2>Failures &amp; Suspected Contract Drift (${attentionItems.length})</h2>
    <div class="table-scroll">
      <table>
        <thead><tr><th>ID</th><th>Status</th><th>Triage / Drift</th><th>What It Was Supposed to Test</th><th>Interpretation</th></tr></thead>
        <tbody>${attentionRows}</tbody>
      </table>
    </div>
  </section>`
      : ""
  }

  ${groupedSections}

  <footer>
    Zero-JS standalone static report. Results reflect executed checks only; unrun cases remain unverified.
    ${summary.selection.baselinePath ? ` Compared against baseline: ${escapeHtml(summary.selection.baselinePath)}.` : ""}
  </footer>
</main>
</body>
</html>`;

  return redactSecrets(rawHtml);
}
