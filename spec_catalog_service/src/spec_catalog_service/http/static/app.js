// Spec Catalog Local Web UI Client (Hierarchical Split-Pane)

(function () {
  "use strict";

  const PAGE_LIMIT = 25;
  const HIERARCHY_FETCH_LIMIT = 100;
  const DETAIL_CONCURRENCY = 6;

  // Application State
  let browseMode = "hierarchy"; // "hierarchy" | "releases"
  let hierarchySupported = false;
  let capabilitiesCache = null;

  let searchQuery = "";
  let selectedCategory = "";
  let selectedStatus = "";
  let searchTimer = null;

  // Releases pagination
  let currentOffset = 0;
  let totalReleases = 0;
  let releaseItems = [];

  // Hierarchy data & tree expansion state
  let fcSummaries = [];
  const fcDetailCache = new Map(); // fcId -> full FC detail payload
  const releaseDetailCache = new Map(); // `${key}@${version}` -> { comp, ver, evidence }
  const expandedCategories = new Set();
  const expandedFcs = new Set();
  let hasInitializedExpansion = false;

  // Current selection in right detail workspace
  // { type: "fc", fcId, implId } | { type: "release", key, version } | null
  let currentSelection = null;
  let activeLoadToken = 0;
  let activeDetailToken = 0;

  // DOM Elements
  const elStatus = document.getElementById("service-status");
  const elBannerDisconnected = document.getElementById("alert-disconnected");
  const elModeSwitch = document.getElementById("view-mode-switch");
  const btnModeHierarchy = document.getElementById("btn-mode-hierarchy");
  const btnModeReleases = document.getElementById("btn-mode-releases");
  const elSearch = document.getElementById("input-search");
  const elCategory = document.getElementById("select-category");
  const elStatusFilter = document.getElementById("select-status");
  const elCatalogCount = document.getElementById("catalog-count");
  const elTreeExpandControls = document.getElementById("tree-expand-controls");
  const btnExpandAll = document.getElementById("btn-expand-all");
  const btnCollapseAll = document.getElementById("btn-collapse-all");
  const elTree = document.getElementById("catalog-tree");
  const elLoading = document.getElementById("state-loading");
  const elEmpty = document.getElementById("state-empty");
  const elPaginationBar = document.getElementById("pagination-bar");
  const btnPrev = document.getElementById("btn-prev-page");
  const btnNext = document.getElementById("btn-next-page");
  const elPageInfo = document.getElementById("pagination-info");

  const elDetailEmpty = document.getElementById("detail-empty");
  const elDetailContent = document.getElementById("detail-content");

  // Upload Modal
  const modalUpload = document.getElementById("modal-upload");
  const btnUpload = document.getElementById("btn-upload");
  const btnCloseUpload = document.getElementById("btn-close-upload");
  const btnCancelUpload = document.getElementById("btn-cancel-upload");
  const formUpload = document.getElementById("form-upload");
  const inputFile = document.getElementById("input-file");
  const uploadFeedback = document.getElementById("upload-feedback");

  function escapeHtml(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeStatus(status) {
    if (status === "reported_passing") return "reported_pass";
    if (status === "reported_failing") return "reported_fail";
    return status || "unreported";
  }

  function getStatusMeta(status) {
    const normalized = normalizeStatus(status);
    const map = {
      reported_pass: { badge: "badge-pass", dot: "dot-pass", label: "Verified Passing" },
      reported_fail: { badge: "badge-fail", dot: "dot-fail", label: "Failing" },
      reported_incomplete: { badge: "badge-incomplete", dot: "dot-incomplete", label: "Incomplete" },
      unreported: { badge: "badge-unreported", dot: "dot-unreported", label: "Unreported" }
    };
    return map[normalized] || { badge: "badge-unreported", dot: "dot-unreported", label: status || "Unreported" };
  }

  function formatStatusBadge(status) {
    const meta = getStatusMeta(status);
    return `<span class="badge ${meta.badge}">${escapeHtml(meta.label)}</span>`;
  }

  function formatStatusDot(status) {
    const meta = getStatusMeta(status);
    return `<span class="status-dot ${meta.dot}" title="${escapeHtml(meta.label)}" aria-label="${escapeHtml(meta.label)}"></span>`;
  }

  function formatCheckStatusBadge(status) {
    const val = String(status || "").toLowerCase();
    if (val === "pass") return '<span class="badge badge-pass">pass</span>';
    if (val === "fail") return '<span class="badge badge-fail">fail</span>';
    return `<span class="badge badge-incomplete">${escapeHtml(status || "unknown")}</span>`;
  }

  function formatBytes(bytes) {
    if (bytes == null || Number.isNaN(Number(bytes))) return "-";
    const n = Number(bytes);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function sanitizeHref(rawHref) {
    const trimmed = String(rawHref || "").trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
    try {
      const parsed = new URL(trimmed, "https://example.invalid");
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return trimmed;
      }
    } catch (_err) {
      return null;
    }
    return null;
  }

  function renderPlainInline(rawText) {
    let html = escapeHtml(rawText);
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    return html;
  }

  // XSS-safe zero-dependency Markdown renderer.
  // Parses links before HTML-escaping href once (avoiding &amp;amp;), and avoids _italic_ so signal names like a_i stay intact.
  function renderInlineMarkdown(rawText) {
    const segments = String(rawText || "").split("`");
    return segments
      .map((seg, idx) => {
        if (idx % 2 === 1) {
          return `<code>${escapeHtml(seg)}</code>`;
        }
        const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
        let out = "";
        let lastIndex = 0;
        let match;
        while ((match = linkRe.exec(seg)) !== null) {
          if (match.index > lastIndex) {
            out += renderPlainInline(seg.slice(lastIndex, match.index));
          }
          const safe = sanitizeHref(match[2]);
          const renderedLabel = renderPlainInline(match[1]);
          out += safe
            ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`
            : renderedLabel;
          lastIndex = linkRe.lastIndex;
        }
        if (lastIndex < seg.length) {
          out += renderPlainInline(seg.slice(lastIndex));
        }
        return out;
      })
      .join("");
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((cell) => cell.trim());
  }

  function isTableSeparator(line) {
    const trimmed = line.trim();
    if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
    const cells = splitTableRow(trimmed);
    return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  }

  function renderMarkdown(markdownText) {
    const source = String(markdownText || "").replace(/\r\n/g, "\n").trim();
    if (!source) {
      return '<p class="text-muted">No documentation provided.</p>';
    }

    const lines = source.split("\n");
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith("```")) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        blocks.push(`<pre class="md-pre"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        continue;
      }

      // Horizontal rule
      if (/^(---|\*\*\*|___)$/.test(trimmed)) {
        blocks.push('<hr class="md-hr">');
        i += 1;
        continue;
      }

      // Heading
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const tag = `h${Math.min(level + 1, 5)}`;
        const cls = `md-h${level}`;
        blocks.push(`<${tag} class="${cls}">${renderInlineMarkdown(headingMatch[2])}</${tag}>`);
        i += 1;
        continue;
      }

      // GFM Table
      if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headers = splitTableRow(trimmed);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const thHtml = headers.map((h) => `<th>${renderInlineMarkdown(h)}</th>`).join("");
        const bodyHtml = rows
          .map((row) => {
            const tds = headers
              .map((_, idx) => `<td>${renderInlineMarkdown(row[idx] || "")}</td>`)
              .join("");
            return `<tr>${tds}</tr>`;
          })
          .join("");
        blocks.push(
          `<div class="table-wrap"><table class="contract-table md-table"><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`
        );
        continue;
      }

      // Blockquote
      if (trimmed.startsWith(">")) {
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i += 1;
        }
        blocks.push(`<blockquote class="md-quote">${renderInlineMarkdown(quoteLines.join(" "))}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^[-*]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^[-*]\s+/, ""))}</li>`);
          i += 1;
        }
        blocks.push(`<ul class="md-list">${items.join("")}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(`<li>${renderInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
          i += 1;
        }
        blocks.push(`<ol class="md-list">${items.join("")}</ol>`);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].trim().startsWith("```") &&
        !/^(#{1,4})\s+/.test(lines[i].trim()) &&
        !/^[-*]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim()) &&
        !lines[i].trim().startsWith(">") &&
        !/^(---|\*\*\*|___)$/.test(lines[i].trim()) &&
        !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        paraLines.push(lines[i].trim());
        i += 1;
      }
      blocks.push(`<p class="md-p">${renderInlineMarkdown(paraLines.join(" "))}</p>`);
    }

    return `<div class="markdown-body">${blocks.join("")}</div>`;
  }

  async function checkHealth() {
    try {
      const res = await fetch("/api/spec-catalog/v1/health");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      elStatus.className = data.status === "ready" ? "status-indicator status-ready" : "status-indicator status-connecting";
      elStatus.textContent = data.status === "ready" ? "Service Ready" : `Status: ${data.status}`;
      elBannerDisconnected.classList.add("hidden");
    } catch (_err) {
      elStatus.className = "status-indicator status-error";
      elStatus.textContent = "Disconnected";
      elBannerDisconnected.classList.remove("hidden");
    }
  }

  function populateCategoryFilter() {
    const prev = selectedCategory;
    const caps = capabilitiesCache || {};
    const list = browseMode === "hierarchy"
      ? (caps.hierarchy_categories || caps.categories || [])
      : (caps.exact_release_categories || caps.categories || []);
    elCategory.innerHTML = '<option value="">All Categories</option>';
    list.forEach((cat) => {
      const opt = document.createElement("option");
      opt.value = cat;
      opt.textContent = cat;
      elCategory.appendChild(opt);
    });
    selectedCategory = list.includes(prev) ? prev : "";
    elCategory.value = selectedCategory;
  }

  function syncModeUI() {
    if (hierarchySupported) {
      elModeSwitch.classList.remove("hidden");
      btnModeHierarchy.setAttribute("aria-pressed", browseMode === "hierarchy" ? "true" : "false");
      btnModeReleases.setAttribute("aria-pressed", browseMode === "releases" ? "true" : "false");
    } else {
      elModeSwitch.classList.add("hidden");
      browseMode = "releases";
    }

    if (browseMode === "hierarchy") {
      elTree.setAttribute("role", "tree");
      elTreeExpandControls.classList.remove("hidden");
      elPaginationBar.classList.add("hidden");
      elSearch.placeholder = "Search Functional Components or uArch Implementations...";
    } else {
      elTree.setAttribute("role", "list");
      elTreeExpandControls.classList.add("hidden");
      elPaginationBar.classList.remove("hidden");
      elSearch.placeholder = "Search exact releases by ID, summary, or tag...";
    }

    populateCategoryFilter();
  }

  async function loadCapabilities() {
    try {
      const res = await fetch("/api/spec-catalog/v1/capabilities");
      if (res.ok) {
        capabilitiesCache = await res.json();
        hierarchySupported = Boolean(capabilitiesCache.hierarchy_supported);
        if (!hierarchySupported) {
          browseMode = "releases";
        }
      }
    } catch (_err) {
      hierarchySupported = false;
      browseMode = "releases";
    }
    syncModeUI();
  }

  async function fetchFcDetail(fcId) {
    if (fcDetailCache.has(fcId)) {
      return fcDetailCache.get(fcId);
    }
    const res = await fetch(`/api/spec-catalog/v1/functional-components/${encodeURIComponent(fcId)}`);
    if (!res.ok) throw new Error(`Failed to load Functional Component ${fcId} (HTTP ${res.status})`);
    const fc = await res.json();
    fcDetailCache.set(fcId, fc);
    return fc;
  }

  async function prefetchFcDetails(fcIds) {
    const missing = fcIds.filter((id) => !fcDetailCache.has(id));
    for (let i = 0; i < missing.length; i += DETAIL_CONCURRENCY) {
      const batch = missing.slice(i, i + DETAIL_CONCURRENCY);
      await Promise.allSettled(batch.map((id) => fetchFcDetail(id)));
    }
  }

  async function fetchReleasePayload(key, version) {
    const cacheKey = `${key}@${version}`;
    if (releaseDetailCache.has(cacheKey)) {
      return releaseDetailCache.get(cacheKey);
    }
    const [compRes, verRes, evRes] = await Promise.all([
      fetch(`/api/spec-catalog/v1/components/${encodeURIComponent(key)}`),
      fetch(`/api/spec-catalog/v1/components/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}`),
      fetch(`/api/spec-catalog/v1/components/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}/evidence`)
    ]);
    if (!compRes.ok || !verRes.ok) throw new Error("Failed to load release details");
    const comp = await compRes.json();
    const ver = await verRes.json();
    const ev = evRes.ok ? await evRes.json() : { items: [] };
    const payload = { comp, ver, evidence: ev.items || [] };
    releaseDetailCache.set(cacheKey, payload);
    return payload;
  }

  async function fetchAllFunctionalComponents() {
    const collected = [];
    let offset = 0;
    let total = 0;
    do {
      const params = new URLSearchParams({
        limit: String(HIERARCHY_FETCH_LIMIT),
        offset: String(offset)
      });
      if (searchQuery) params.set("q", searchQuery);
      if (selectedCategory) params.set("category", selectedCategory);
      const res = await fetch(`/api/spec-catalog/v1/functional-components?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      total = data.total || 0;
      const items = data.items || [];
      collected.push(...items);
      offset += items.length;
      if (!items.length) break;
    } while (offset < total);
    return collected;
  }

  function getFilteredImplementations(fcDetail, fcSummary) {
    const impls = fcDetail ? (fcDetail.implementations || []) : [];
    const targetStatus = selectedStatus ? normalizeStatus(selectedStatus) : "";

    if (!impls.length) {
      if (!targetStatus) return [];
      const defStatus = fcSummary && fcSummary.default_release
        ? normalizeStatus(fcSummary.default_release.functional_status)
        : "unreported";
      return defStatus === targetStatus ? [] : null;
    }

    if (!targetStatus) return impls;
    const matched = impls.filter((impl) => normalizeStatus(impl.functional_status) === targetStatus);
    return matched.length ? matched : null;
  }

  function buildHierarchyModel() {
    const categoriesMap = new Map();
    let visibleFcCount = 0;
    let visibleImplCount = 0;

    fcSummaries.forEach((fc) => {
      const detail = fcDetailCache.get(fc.id) || null;
      const visibleImpls = getFilteredImplementations(detail, fc);
      if (visibleImpls === null) return;

      visibleFcCount += 1;
      visibleImplCount += detail ? visibleImpls.length : (fc.implementation_count || 0);

      if (!categoriesMap.has(fc.category)) {
        categoriesMap.set(fc.category, []);
      }
      categoriesMap.get(fc.category).push({
        summary: fc,
        detail,
        visibleImpls
      });
    });

    const sortedCategories = Array.from(categoriesMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    return { sortedCategories, visibleFcCount, visibleImplCount };
  }

  function ensureInitialExpansion(sortedCategories) {
    if (hasInitializedExpansion) return;
    sortedCategories.forEach(([category, nodes]) => {
      expandedCategories.add(category);
      nodes.forEach((n) => expandedFcs.add(n.summary.id));
    });
    hasInitializedExpansion = true;
  }

  function renderHierarchyTree() {
    elTree.innerHTML = "";
    const { sortedCategories, visibleFcCount, visibleImplCount } = buildHierarchyModel();
    ensureInitialExpansion(sortedCategories);

    elCatalogCount.textContent = `${visibleFcCount} Functional · ${visibleImplCount} uArch`;

    if (!sortedCategories.length) {
      elEmpty.classList.remove("hidden");
      showEmptyDetail("No matching Functional Components", "Adjust your search query or filters to view matching entries.");
      return;
    }
    elEmpty.classList.add("hidden");

    // Auto-select a valid entry if current selection is absent or filtered out
    const visiblePairs = [];
    sortedCategories.forEach(([, nodes]) => {
      nodes.forEach((node) => {
        visiblePairs.push(node);
      });
    });

    const currentNode = currentSelection && currentSelection.type === "fc"
      ? visiblePairs.find((n) => n.summary.id === currentSelection.fcId)
      : null;

    if (!currentNode) {
      const first = visiblePairs[0];
      const firstImpl = first.visibleImpls[0] || (first.detail && first.detail.implementations[0]);
      currentSelection = {
        type: "fc",
        fcId: first.summary.id,
        implId: firstImpl ? firstImpl.id : null
      };
      expandedCategories.add(first.summary.category);
      expandedFcs.add(first.summary.id);
    } else if (
      currentNode.visibleImpls.length &&
      !currentNode.visibleImpls.some((i) => i.id === currentSelection.implId)
    ) {
      currentSelection = {
        type: "fc",
        fcId: currentNode.summary.id,
        implId: currentNode.visibleImpls[0].id
      };
    }

    sortedCategories.forEach(([category, nodes]) => {
      const isCatExpanded = expandedCategories.has(category);
      const group = document.createElement("div");
      group.className = "tree-category-group";
      group.setAttribute("role", "treeitem");
      group.setAttribute("aria-expanded", String(isCatExpanded));

      const catBtn = document.createElement("button");
      catBtn.type = "button";
      catBtn.className = "tree-category-btn";
      catBtn.setAttribute("data-category-node", category);
      catBtn.setAttribute("aria-expanded", String(isCatExpanded));
      catBtn.innerHTML = `
        <span class="tree-category-left">
          <span class="tree-chevron ${isCatExpanded ? "expanded" : ""}" aria-hidden="true">&#9654;</span>
          <span>${escapeHtml(category)}</span>
        </span>
        <span class="tree-count-pill">${nodes.length}</span>
      `;
      catBtn.addEventListener("click", () => {
        if (expandedCategories.has(category)) {
          expandedCategories.delete(category);
        } else {
          expandedCategories.add(category);
        }
        renderHierarchyTree();
      });
      group.appendChild(catBtn);

      if (isCatExpanded) {
        const fcList = document.createElement("div");
        fcList.className = "tree-fc-list";
        fcList.setAttribute("role", "group");

        nodes.forEach(({ summary: fc, detail, visibleImpls }) => {
          const isFcExpanded = expandedFcs.has(fc.id);
          const isFcSelected = currentSelection && currentSelection.type === "fc" && currentSelection.fcId === fc.id;
          const defStatus = fc.default_release ? fc.default_release.functional_status : "unreported";

          const fcNode = document.createElement("div");
          fcNode.className = "tree-fc-node";
          fcNode.setAttribute("role", "treeitem");
          fcNode.setAttribute("aria-expanded", String(isFcExpanded));

          const fcRow = document.createElement("div");
          fcRow.className = `tree-fc-row ${isFcSelected ? "selected" : ""}`;

          const toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "tree-fc-toggle";
          toggleBtn.setAttribute("aria-label", `${isFcExpanded ? "Collapse" : "Expand"} ${fc.name}`);
          toggleBtn.innerHTML = `<span class="tree-chevron ${isFcExpanded ? "expanded" : ""}" aria-hidden="true">&#9654;</span>`;
          toggleBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            if (expandedFcs.has(fc.id)) {
              expandedFcs.delete(fc.id);
              renderHierarchyTree();
            } else {
              expandedFcs.add(fc.id);
              if (!fcDetailCache.has(fc.id)) {
                try {
                  await fetchFcDetail(fc.id);
                } catch (_err) {
                  // Keep tree responsive even if detail fetch fails
                }
              }
              renderHierarchyTree();
            }
          });

          const selectBtn = document.createElement("button");
          selectBtn.type = "button";
          selectBtn.className = "tree-fc-select";
          selectBtn.setAttribute("data-fc-id", fc.id);
          selectBtn.innerHTML = `
            <span class="tree-fc-title-wrap">
              <span class="tree-fc-name">${escapeHtml(fc.name)}</span>
              <span class="tree-fc-id">${escapeHtml(fc.id)}</span>
            </span>
            <span class="tree-fc-meta">
              <span class="tree-count-pill">${escapeHtml(String(visibleImpls.length || fc.implementation_count || 0))} uArch</span>
              ${formatStatusDot(defStatus)}
            </span>
          `;
          selectBtn.addEventListener("click", () => {
            expandedCategories.add(fc.category);
            expandedFcs.add(fc.id);
            const firstMatch = visibleImpls[0] || (detail && detail.implementations.find((i) => i.is_default)) || (detail && detail.implementations[0]);
            currentSelection = {
              type: "fc",
              fcId: fc.id,
              implId: firstMatch ? firstMatch.id : null
            };
            renderHierarchyTree();
            void renderActiveSelection();
          });

          fcRow.appendChild(toggleBtn);
          fcRow.appendChild(selectBtn);
          fcNode.appendChild(fcRow);

          if (isFcExpanded && visibleImpls.length) {
            const implList = document.createElement("div");
            implList.className = "tree-impl-list";
            implList.setAttribute("role", "group");

            visibleImpls.forEach((impl) => {
              const isImplSelected = isFcSelected && currentSelection.implId === impl.id;
              const implBtn = document.createElement("button");
              implBtn.type = "button";
              implBtn.className = `tree-impl-btn ${isImplSelected ? "selected" : ""}`;
              implBtn.setAttribute("role", "treeitem");
              implBtn.setAttribute("data-fc-id", fc.id);
              implBtn.setAttribute("data-impl-id", impl.id);
              implBtn.innerHTML = `
                <span class="tree-impl-info">
                  <span class="tree-impl-name">${escapeHtml(impl.name)}</span>
                  <span class="tree-impl-sub">${escapeHtml(impl.release.id)} &middot; v${escapeHtml(impl.release.version)}</span>
                </span>
                <span class="tree-impl-badges">
                  ${impl.is_default ? '<span class="tag tag-default">Default</span>' : ""}
                  ${formatStatusDot(impl.functional_status)}
                </span>
              `;
              implBtn.addEventListener("click", () => {
                currentSelection = {
                  type: "fc",
                  fcId: fc.id,
                  implId: impl.id
                };
                renderHierarchyTree();
                void renderActiveSelection();
              });
              implList.appendChild(implBtn);
            });
            fcNode.appendChild(implList);
          }

          fcList.appendChild(fcNode);
        });

        group.appendChild(fcList);
      }

      elTree.appendChild(group);
    });
  }

  function renderReleaseSidebar() {
    elTree.innerHTML = "";
    elCatalogCount.textContent = `${totalReleases} Release${totalReleases === 1 ? "" : "s"}`;

    if (!releaseItems.length) {
      elEmpty.classList.remove("hidden");
      showEmptyDetail("No matching Releases", "Adjust your search query or filters to view matching Component releases.");
      return;
    }
    elEmpty.classList.add("hidden");

    const stillVisible = currentSelection &&
      currentSelection.type === "release" &&
      releaseItems.some((it) => it.key === currentSelection.key && it.version === currentSelection.version);

    if (!stillVisible) {
      currentSelection = {
        type: "release",
        key: releaseItems[0].key,
        version: releaseItems[0].version
      };
    }

    const grouped = new Map();
    releaseItems.forEach((item) => {
      if (!grouped.has(item.category)) grouped.set(item.category, []);
      grouped.get(item.category).push(item);
    });

    Array.from(grouped.entries()).forEach(([category, items]) => {
      const catGroup = document.createElement("div");
      catGroup.className = "tree-category-group";

      const catHeader = document.createElement("div");
      catHeader.className = "tree-category-btn";
      catHeader.innerHTML = `
        <span class="tree-category-left"><span>${escapeHtml(category)}</span></span>
        <span class="tree-count-pill">${items.length}</span>
      `;
      catGroup.appendChild(catHeader);

      const listEl = document.createElement("div");
      listEl.className = "tree-fc-list";

      items.forEach((item) => {
        const isSelected = currentSelection &&
          currentSelection.type === "release" &&
          currentSelection.key === item.key &&
          currentSelection.version === item.version;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `release-item-btn ${isSelected ? "selected" : ""}`;
        btn.setAttribute("data-release-key", item.key);
        btn.setAttribute("data-release-version", item.version);
        btn.innerHTML = `
          <div class="release-item-top">
            <span class="release-item-id">${escapeHtml(item.id)}</span>
            <span class="tag">v${escapeHtml(item.version)}</span>
          </div>
          <div class="release-item-summary">${escapeHtml(item.summary)}</div>
          <div class="release-item-bottom">
            <span class="tag">${escapeHtml(item.implementation_kind || item.implementation)}</span>
            ${formatStatusBadge(item.functional_status)}
          </div>
        `;
        btn.addEventListener("click", () => {
          currentSelection = { type: "release", key: item.key, version: item.version };
          renderReleaseSidebar();
          void renderActiveSelection();
        });
        listEl.appendChild(btn);
      });

      catGroup.appendChild(listEl);
      elTree.appendChild(catGroup);
    });
  }

  function renderPagination() {
    if (totalReleases === 0) {
      elPageInfo.textContent = "Showing 0 of 0";
      btnPrev.disabled = true;
      btnNext.disabled = true;
      return;
    }
    const start = currentOffset + 1;
    const end = Math.min(currentOffset + PAGE_LIMIT, totalReleases);
    elPageInfo.textContent = `Showing ${start}-${end} of ${totalReleases}`;
    btnPrev.disabled = currentOffset <= 0;
    btnNext.disabled = currentOffset + PAGE_LIMIT >= totalReleases;
  }

  function showEmptyDetail(title, message) {
    elDetailContent.classList.add("hidden");
    elDetailContent.innerHTML = "";
    elDetailEmpty.classList.remove("hidden");
    elDetailEmpty.innerHTML = `
      <h2>${escapeHtml(title)}</h2>
      <p class="text-muted">${escapeHtml(message)}</p>
    `;
  }

  function renderContractRulesHtml(contract, verMeta, reportLimitations) {
    const rules = [];
    if (Array.isArray(contract.rules)) {
      contract.rules.forEach((r) => {
        if (typeof r === "string") rules.push(r);
        else if (r && typeof r === "object") rules.push(r.description || r.summary || JSON.stringify(r));
      });
    }
    if (Array.isArray(verMeta.limitations)) {
      verMeta.limitations.forEach((lim) => {
        if (lim && !rules.includes(lim)) rules.push(lim);
      });
    }
    if (Array.isArray(reportLimitations)) {
      reportLimitations.forEach((lim) => {
        if (lim && !rules.includes(lim)) rules.push(lim);
      });
    }
    if (!rules.length) return "";
    return `
      <h3 class="subsection-title">Rules &amp; Operational Constraints</h3>
      <ul class="rules-list">
        ${rules.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
      </ul>
    `;
  }

  function renderChecksTableHtml(evidence) {
    if (!evidence.length) {
      return '<p class="text-muted">No verification evidence submitted for this release yet.</p>';
    }
    const latest = evidence[evidence.length - 1] || {};
    const report = latest.report || {};
    const checks = Array.isArray(report.checks) ? report.checks : [];
    const tools = report.tools || {};
    const toolTags = Object.entries(tools)
      .map(([k, v]) => `<span class="tag">${escapeHtml(k)} ${escapeHtml(v)}</span>`)
      .join(" ");

    const rowsHtml = checks.map((c) => `
      <tr>
        <td><code>${escapeHtml(c.kind)}</code></td>
        <td><code>${escapeHtml(c.preset || "default")}</code></td>
        <td>${formatCheckStatusBadge(c.status)}</td>
        <td><code>${c.seed != null ? escapeHtml(String(c.seed)) : "-"}</code></td>
        <td>${escapeHtml(c.summary)}</td>
      </tr>
    `).join("") || '<tr><td colspan="5">No checks recorded</td></tr>';

    return `
      <div class="section-header-row" style="margin-bottom: 0.6rem;">
        <span class="text-muted">Recorded at <code>${escapeHtml(latest.received_at || report.created_at || "-")}</code> &middot; ${checks.length} check(s)</span>
        <div>${toolTags}</div>
      </div>
      <div class="table-wrap">
        <table class="contract-table">
          <thead>
            <tr>
              <th>Check</th>
              <th>Preset</th>
              <th>Status</th>
              <th>Seed</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
  }

  async function renderFunctionalWorkspace(fcId, preferredImplId, token) {
    elDetailEmpty.classList.add("hidden");
    elDetailContent.classList.remove("hidden");
    elDetailContent.innerHTML = '<div class="state-view"><div class="spinner"></div><p>Loading Functional Component details...</p></div>';

    try {
      const fc = await fetchFcDetail(fcId);
      if (token !== activeDetailToken) return;

      const implementations = fc.implementations || [];
      if (!implementations.length) {
        throw new Error(`No uArch Implementations registered for ${fc.name}`);
      }

      const activeImpl =
        implementations.find((i) => i.id === preferredImplId) ||
        implementations.find((i) => i.is_default) ||
        implementations[0];

      if (currentSelection && currentSelection.type === "fc") {
        currentSelection.implId = activeImpl.id;
      }

      const rel = activeImpl.release;
      const releasePayload = await fetchReleasePayload(rel.key, rel.version);
      if (token !== activeDetailToken) return;

      const contract = fc.contract || { timing: {}, parameters: [], ports: [] };
      const timing = contract.timing || {};
      const verMeta = releasePayload.ver.metadata || {};
      const latestReport = ((releasePayload.evidence[releasePayload.evidence.length - 1] || {}).report) || {};
      const downloadUrl = `/api/spec-catalog/v1/components/${encodeURIComponent(rel.key)}/versions/${encodeURIComponent(rel.version)}/download`;

      const paramRows = (contract.parameters || []).map((p) => {
        const bounds = p.constraint || (p.min_value != null && p.max_value != null ? `[${p.min_value}..${p.max_value}]` : "-");
        return `<tr>
          <td><code>${escapeHtml(p.name)}</code></td>
          <td><code>${escapeHtml(p.rtl_type)}</code></td>
          <td><code>${escapeHtml(p.default_value)}</code></td>
          <td><code>${escapeHtml(bounds)}</code></td>
          <td>${escapeHtml(p.description)}</td>
        </tr>`;
      }).join("") || '<tr><td colspan="5">No parameters</td></tr>';

      const portRows = (contract.ports || []).map((p) => `
        <tr>
          <td><code>${escapeHtml(p.name)}</code></td>
          <td><code>${escapeHtml(p.direction)}</code></td>
          <td><code>${escapeHtml(p.width_expr || "1 bit")}</code></td>
          <td>${escapeHtml(p.description)}</td>
        </tr>
      `).join("") || '<tr><td colspan="4">No ports</td></tr>';

      const implCardsHtml = implementations.map((impl) => `
        <button type="button" class="impl-card ${impl.id === activeImpl.id ? "selected" : ""}" data-impl-id="${escapeHtml(impl.id)}">
          <div class="impl-card-header">
            <span class="impl-card-title">
              <strong>${escapeHtml(impl.name)}</strong>
              ${impl.is_default ? '<span class="tag tag-default">Default</span>' : ""}
            </span>
            ${formatStatusBadge(impl.functional_status)}
          </div>
          <div class="impl-card-meta">
            <div><code>${escapeHtml(impl.release.id)}</code> &middot; v${escapeHtml(impl.release.version)}</div>
            <div>${escapeHtml(impl.notes)}</div>
          </div>
        </button>
      `).join("");

      const presets = verMeta.presets || {};
      const presetBadges = Object.entries(presets)
        .map(([pname, pvals]) => {
          const kv = Object.entries(pvals || {}).map(([k, v]) => `${k}=${v}`).join(", ");
          return `<span class="tag"><code>${escapeHtml(pname)}</code>: ${escapeHtml(kv || "default")}</span>`;
        })
        .join(" ");

      const narrativeHtml = renderMarkdown(fc.narrative || "");
      const usageHtml = renderMarkdown(releasePayload.ver.usage_markdown || "");

      elDetailContent.innerHTML = `
        <header class="detail-hero">
          <div class="detail-breadcrumbs">
            <span>${escapeHtml(fc.category)}</span>
            <span class="breadcrumb-sep">/</span>
            <span>${escapeHtml(fc.name)}</span>
            <span class="breadcrumb-sep">/</span>
            <strong>${escapeHtml(activeImpl.name)}</strong>
          </div>
          <div class="detail-hero-top">
            <div class="detail-title-group">
              <div class="detail-title-row">
                <h2 class="detail-title">${escapeHtml(fc.name)}</h2>
                <code>${escapeHtml(fc.id)}</code>
                <span class="tag">contract v${escapeHtml(fc.contract_version)}</span>
                ${formatStatusBadge(activeImpl.functional_status)}
              </div>
              <p class="detail-summary">${escapeHtml(fc.summary)}</p>
            </div>
            <div class="detail-actions">
              <a href="${escapeHtml(downloadUrl)}" class="btn btn-primary" download>Download .spec Package</a>
            </div>
          </div>
          <div class="detail-facts-grid">
            <div class="fact-item">
              <span class="fact-label">Category</span>
              <span class="fact-value">${escapeHtml(fc.category)}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Protocol</span>
              <span class="fact-value">${escapeHtml(contract.protocol || "none")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Latency</span>
              <span class="fact-value">${escapeHtml(timing.latency || "-")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Throughput</span>
              <span class="fact-value">${escapeHtml(timing.throughput || "-")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Reset</span>
              <span class="fact-value">${escapeHtml(timing.reset || "-")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Active Release</span>
              <span class="fact-value">${escapeHtml(rel.id)} v${escapeHtml(rel.version)}</span>
            </div>
          </div>
        </header>

        <section class="section-box" aria-label="uArch Implementations">
          <div class="section-header-row">
            <h3 class="section-title">uArch Implementations (${implementations.length})</h3>
            <span class="text-muted">Select an implementation to inspect its release &amp; verification checks</span>
          </div>
          <div class="impl-list">${implCardsHtml}</div>
        </section>

        <section class="section-box" aria-label="Interface Contract">
          <h3 class="section-title">Interface Contract</h3>
          <h4 class="subsection-title">Parameters</h4>
          <div class="table-wrap">
            <table class="contract-table">
              <thead><tr><th>Parameter</th><th>Type</th><th>Default</th><th>Legal Values</th><th>Description</th></tr></thead>
              <tbody>${paramRows}</tbody>
            </table>
          </div>
          <h4 class="subsection-title">Ports</h4>
          <div class="table-wrap">
            <table class="contract-table">
              <thead><tr><th>Port</th><th>Direction</th><th>Width</th><th>Description</th></tr></thead>
              <tbody>${portRows}</tbody>
            </table>
          </div>
          ${renderContractRulesHtml(contract, verMeta, latestReport.limitations)}
        </section>

        <section class="section-box" aria-label="Shared Narrative Specification">
          <h3 class="section-title">Shared Narrative Specification</h3>
          ${narrativeHtml}
        </section>

        <section class="section-box" aria-label="Selected Release and Verification">
          <div class="section-header-row">
            <h3 class="section-title">Selected Release: ${escapeHtml(activeImpl.name)} (${escapeHtml(rel.id)} v${escapeHtml(rel.version)})</h3>
            <a href="${escapeHtml(downloadUrl)}" class="btn btn-secondary btn-sm" download>Download .spec</a>
          </div>
          <table class="detail-meta-table">
            <tr><th>VLNV</th><td>${escapeHtml(releasePayload.ver.vlnv || "-")}</td></tr>
            <tr><th>Release Key</th><td>${escapeHtml(rel.key)}</td></tr>
            <tr><th>Package SHA-256</th><td>${escapeHtml(rel.package_sha256)}</td></tr>
            <tr><th>Source Revision</th><td>${escapeHtml(releasePayload.ver.source_revision_hash)}</td></tr>
            <tr><th>Package Size</th><td>${escapeHtml(formatBytes(releasePayload.ver.package_size_bytes))}</td></tr>
            <tr><th>Licence</th><td>${escapeHtml(verMeta.licence || "Unspecified")}</td></tr>
            ${presetBadges ? `<tr><th>Verified Presets</th><td>${presetBadges}</td></tr>` : ""}
          </table>

          <h4 class="subsection-title">Verification Checks (${releasePayload.evidence.length} evidence record(s))</h4>
          ${renderChecksTableHtml(releasePayload.evidence)}

          <details class="usage-details" open>
            <summary class="usage-summary">Implementation Usage Guide (${escapeHtml(rel.id)})</summary>
            <div class="usage-body">${usageHtml}</div>
          </details>
        </section>
      `;

      elDetailContent.querySelectorAll("button[data-impl-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextId = btn.getAttribute("data-impl-id");
          if (nextId && nextId !== activeImpl.id) {
            currentSelection = { type: "fc", fcId: fc.id, implId: nextId };
            renderHierarchyTree();
            void renderActiveSelection();
          }
        });
      });
    } catch (err) {
      if (token !== activeDetailToken) return;
      elDetailContent.innerHTML = `<div class="banner banner-error">${escapeHtml(err.message)}</div>`;
    }
  }

  async function renderReleaseWorkspace(key, version, token) {
    elDetailEmpty.classList.add("hidden");
    elDetailContent.classList.remove("hidden");
    elDetailContent.innerHTML = '<div class="state-view"><div class="spinner"></div><p>Loading release details...</p></div>';

    try {
      const { comp, ver, evidence } = await fetchReleasePayload(key, version);
      if (token !== activeDetailToken) return;

      const meta = ver.metadata || {};
      const timing = meta.timing || {};
      const latestReport = ((evidence[evidence.length - 1] || {}).report) || {};
      const downloadUrl = `/api/spec-catalog/v1/components/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}/download`;
      const parentFcId = meta.functional_component_id || null;

      elDetailContent.innerHTML = `
        <header class="detail-hero">
          <div class="detail-breadcrumbs">
            <span>${escapeHtml(comp.category)}</span>
            <span class="breadcrumb-sep">/</span>
            <strong>${escapeHtml(comp.id)} v${escapeHtml(version)}</strong>
          </div>
          <div class="detail-hero-top">
            <div class="detail-title-group">
              <div class="detail-title-row">
                <h2 class="detail-title">${escapeHtml(comp.id)}</h2>
                <span class="tag">v${escapeHtml(version)}</span>
                <span class="tag">${escapeHtml(ver.implementation_kind || ver.implementation)}</span>
                ${formatStatusBadge(ver.functional_status)}
              </div>
              <p class="detail-summary">${escapeHtml(ver.summary)}</p>
            </div>
            <div class="detail-actions">
              ${parentFcId && hierarchySupported ? `<button type="button" id="btn-open-parent-fc" class="btn btn-secondary">View Functional Component</button>` : ""}
              <a href="${escapeHtml(downloadUrl)}" class="btn btn-primary" download>Download .spec Package</a>
            </div>
          </div>
          <div class="detail-facts-grid">
            <div class="fact-item">
              <span class="fact-label">Category</span>
              <span class="fact-value">${escapeHtml(comp.category)}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Protocol</span>
              <span class="fact-value">${escapeHtml(meta.protocol || "none")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Latency</span>
              <span class="fact-value">${escapeHtml(timing.latency || "-")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Throughput</span>
              <span class="fact-value">${escapeHtml(timing.throughput || "-")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Reset</span>
              <span class="fact-value">${escapeHtml(timing.reset || "-")}</span>
            </div>
            <div class="fact-item">
              <span class="fact-label">Package Size</span>
              <span class="fact-value">${escapeHtml(formatBytes(ver.package_size_bytes))}</span>
            </div>
          </div>
        </header>

        <section class="section-box" aria-label="Exact Release Metadata">
          <h3 class="section-title">Exact Release Metadata</h3>
          <table class="detail-meta-table">
            <tr><th>Component ID</th><td>${escapeHtml(comp.id)}</td></tr>
            <tr><th>VLNV</th><td>${escapeHtml(ver.vlnv || "-")}</td></tr>
            <tr><th>Package Key</th><td>${escapeHtml(key)}</td></tr>
            <tr><th>Package SHA-256</th><td>${escapeHtml(ver.package_sha256)}</td></tr>
            <tr><th>Source Revision</th><td>${escapeHtml(ver.source_revision_hash)}</td></tr>
            <tr><th>Licence</th><td>${escapeHtml(meta.licence || "Unspecified")}</td></tr>
            ${parentFcId ? `<tr><th>Functional Component</th><td><code>${escapeHtml(parentFcId)}</code> (${escapeHtml(meta.implementation_name || meta.implementation_id || "-")})</td></tr>` : ""}
          </table>
          ${renderContractRulesHtml({}, meta, latestReport.limitations)}
        </section>

        <section class="section-box" aria-label="Usage Guide">
          <h3 class="section-title">Usage Guide</h3>
          ${renderMarkdown(ver.usage_markdown || ver.summary || "")}
        </section>

        <section class="section-box" aria-label="Verification Evidence">
          <h3 class="section-title">Verification Checks (${evidence.length} evidence record(s))</h3>
          ${renderChecksTableHtml(evidence)}
        </section>
      `;

      const parentBtn = document.getElementById("btn-open-parent-fc");
      if (parentBtn && parentFcId) {
        parentBtn.addEventListener("click", () => {
          browseMode = "hierarchy";
          currentSelection = {
            type: "fc",
            fcId: parentFcId,
            implId: meta.implementation_id || null
          };
          syncModeUI();
          void loadCatalog();
        });
      }
    } catch (err) {
      if (token !== activeDetailToken) return;
      elDetailContent.innerHTML = `<div class="banner banner-error">${escapeHtml(err.message)}</div>`;
    }
  }

  async function renderActiveSelection() {
    const token = ++activeDetailToken;
    if (!currentSelection) {
      showEmptyDetail("Select a Functional Component or Release", "Choose an item from the catalog sidebar to inspect its details.");
      return;
    }
    if (currentSelection.type === "fc") {
      await renderFunctionalWorkspace(currentSelection.fcId, currentSelection.implId, token);
    } else if (currentSelection.type === "release") {
      await renderReleaseWorkspace(currentSelection.key, currentSelection.version, token);
    }
  }

  async function loadCatalog() {
    const loadToken = ++activeLoadToken;
    elTree.innerHTML = "";
    elEmpty.classList.add("hidden");
    elLoading.classList.remove("hidden");

    try {
      if (browseMode === "hierarchy") {
        fcSummaries = await fetchAllFunctionalComponents();
        if (loadToken !== activeLoadToken) return;
        await prefetchFcDetails(fcSummaries.map((fc) => fc.id));
        if (loadToken !== activeLoadToken) return;
        renderHierarchyTree();
        await renderActiveSelection();
      } else {
        const params = new URLSearchParams({
          limit: String(PAGE_LIMIT),
          offset: String(currentOffset)
        });
        if (searchQuery) params.set("q", searchQuery);
        if (selectedCategory) params.set("category", selectedCategory);
        if (selectedStatus) params.set("functional_status", selectedStatus);

        const res = await fetch(`/api/spec-catalog/v1/components?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (loadToken !== activeLoadToken) return;

        totalReleases = data.total || 0;
        releaseItems = data.items || [];
        renderReleaseSidebar();
        renderPagination();
        await renderActiveSelection();
      }
    } catch (_err) {
      if (loadToken !== activeLoadToken) return;
      elBannerDisconnected.classList.remove("hidden");
      totalReleases = 0;
      renderPagination();
      showEmptyDetail("Service Unavailable", "Unable to load catalog entries from the local Spec Catalog service.");
    } finally {
      if (loadToken === activeLoadToken) {
        elLoading.classList.add("hidden");
      }
    }
  }

  // Event Listeners
  btnModeHierarchy.addEventListener("click", () => {
    if (!hierarchySupported || browseMode === "hierarchy") return;
    browseMode = "hierarchy";
    currentOffset = 0;
    currentSelection = null;
    syncModeUI();
    void loadCatalog();
  });

  btnModeReleases.addEventListener("click", () => {
    if (browseMode === "releases") return;
    browseMode = "releases";
    currentOffset = 0;
    currentSelection = null;
    syncModeUI();
    void loadCatalog();
  });

  elSearch.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = elSearch.value.trim();
      currentOffset = 0;
      void loadCatalog();
    }, 180);
  });

  elCategory.addEventListener("change", () => {
    selectedCategory = elCategory.value;
    currentOffset = 0;
    void loadCatalog();
  });

  elStatusFilter.addEventListener("change", () => {
    selectedStatus = elStatusFilter.value;
    currentOffset = 0;
    if (browseMode === "hierarchy") {
      renderHierarchyTree();
      void renderActiveSelection();
    } else {
      void loadCatalog();
    }
  });

  btnExpandAll.addEventListener("click", () => {
    fcSummaries.forEach((fc) => {
      expandedCategories.add(fc.category);
      expandedFcs.add(fc.id);
    });
    renderHierarchyTree();
  });

  btnCollapseAll.addEventListener("click", () => {
    expandedCategories.clear();
    expandedFcs.clear();
    renderHierarchyTree();
  });

  btnPrev.addEventListener("click", () => {
    if (currentOffset > 0) {
      currentOffset = Math.max(0, currentOffset - PAGE_LIMIT);
      void loadCatalog();
    }
  });

  btnNext.addEventListener("click", () => {
    if (currentOffset + PAGE_LIMIT < totalReleases) {
      currentOffset += PAGE_LIMIT;
      void loadCatalog();
    }
  });

  btnUpload.addEventListener("click", () => {
    uploadFeedback.className = "feedback-box hidden";
    uploadFeedback.textContent = "";
    formUpload.reset();
    modalUpload.showModal();
  });
  btnCloseUpload.addEventListener("click", () => modalUpload.close());
  btnCancelUpload.addEventListener("click", () => modalUpload.close());

  formUpload.addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = inputFile.files[0];
    if (!file) return;

    uploadFeedback.className = "feedback-box";
    uploadFeedback.textContent = "Uploading and validating package...";

    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch("/api/spec-catalog/v1/uploads", {
        method: "POST",
        body: formData
      });
      const data = await res.json();
      if (res.status === 201 || res.status === 200) {
        uploadFeedback.className = "feedback-box success";
        uploadFeedback.textContent = res.status === 201
          ? `Successfully published ${data.version.id} version ${data.version.version}!`
          : `Identical package already exists: ${data.version.id} version ${data.version.version}.`;
        fcDetailCache.clear();
        releaseDetailCache.clear();
        setTimeout(() => {
          modalUpload.close();
          void loadCapabilities().then(() => loadCatalog());
        }, 800);
      } else {
        const err = data.error || {};
        uploadFeedback.className = "feedback-box error";
        uploadFeedback.textContent = `Upload failed (${err.code || res.status}): ${err.message || "Unknown error"}`;
      }
    } catch (err) {
      uploadFeedback.className = "feedback-box error";
      uploadFeedback.textContent = `Upload error: ${err.message}`;
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalUpload.open) {
      modalUpload.close();
    }
  });

  if (typeof globalThis !== "undefined") {
    globalThis.__specCatalogUi = {
      renderMarkdown,
      renderInlineMarkdown,
      sanitizeHref,
      normalizeStatus
    };
  }

  // Initialization
  async function init() {
    await checkHealth();
    await loadCapabilities();
    await loadCatalog();
    setInterval(checkHealth, 15000);
  }
  if (typeof document !== "undefined" && !globalThis.__SPEC_CATALOG_SKIP_INIT) {
    void init();
  }
})();
