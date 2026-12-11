// Spec Catalog Local Web UI Client

(function () {
  "use strict";

  // State
  let currentOffset = 0;
  const pageLimit = 12;
  let totalItems = 0;
  let searchQuery = "";
  let selectedCategory = "";
  let selectedStatus = "";
  let searchTimer = null;
  let browseMode = "hierarchy"; // "hierarchy" | "releases"
  let hierarchySupported = false;
  let capabilitiesCache = null;

  // DOM Elements
  const elStatus = document.getElementById("service-status");
  const elBannerDisconnected = document.getElementById("alert-disconnected");
  const elModeSwitch = document.getElementById("view-mode-switch");
  const btnModeHierarchy = document.getElementById("btn-mode-hierarchy");
  const btnModeReleases = document.getElementById("btn-mode-releases");
  const elSearch = document.getElementById("input-search");
  const elCategory = document.getElementById("select-category");
  const elStatusFilter = document.getElementById("select-status");
  const elGrid = document.getElementById("components-grid");
  const elLoading = document.getElementById("state-loading");
  const elEmpty = document.getElementById("state-empty");
  const btnPrev = document.getElementById("btn-prev-page");
  const btnNext = document.getElementById("btn-next-page");
  const elPageInfo = document.getElementById("pagination-info");

  // Modals
  const modalDetails = document.getElementById("modal-details");
  const modalDetailsTitle = document.getElementById("modal-details-title");
  const modalDetailsBody = document.getElementById("modal-details-body");
  const btnCloseDetails = document.getElementById("btn-close-details");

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

  function formatStatusBadge(status) {
    const labelMap = {
      reported_passing: ["badge-pass", "Verified Passing"],
      reported_failing: ["badge-fail", "Failing"],
      reported_incomplete: ["badge-incomplete", "Incomplete"],
      unreported: ["badge-unreported", "Unreported"]
    };
    const entry = labelMap[status] || ["badge-unreported", status || "Unreported"];
    return `<span class="badge ${entry[0]}">${escapeHtml(entry[1])}</span>`;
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
      elStatusFilter.classList.add("hidden");
      elSearch.placeholder = "Search Functional Components or uArch implementations...";
    } else {
      elStatusFilter.classList.remove("hidden");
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
        browseMode = hierarchySupported ? "hierarchy" : "releases";
      }
    } catch (_err) {
      hierarchySupported = false;
      browseMode = "releases";
    }
    syncModeUI();
  }

  async function loadCatalog() {
    elGrid.innerHTML = "";
    elEmpty.classList.add("hidden");
    elLoading.classList.remove("hidden");

    const params = new URLSearchParams({
      limit: String(pageLimit),
      offset: String(currentOffset)
    });
    if (searchQuery) params.set("q", searchQuery);
    if (selectedCategory) params.set("category", selectedCategory);

    try {
      if (browseMode === "hierarchy") {
        const res = await fetch(`/api/spec-catalog/v1/functional-components?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        totalItems = data.total || 0;
        renderHierarchyGrid(data.items || []);
      } else {
        if (selectedStatus) params.set("functional_status", selectedStatus);
        const res = await fetch(`/api/spec-catalog/v1/components?${params.toString()}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        totalItems = data.total || 0;
        renderReleaseGrid(data.items || []);
      }
      renderPagination();
    } catch (_err) {
      elBannerDisconnected.classList.remove("hidden");
      totalItems = 0;
      renderPagination();
    } finally {
      elLoading.classList.add("hidden");
    }
  }

  function renderHierarchyGrid(items) {
    if (!items.length) {
      elEmpty.classList.remove("hidden");
      return;
    }
    items.forEach((fc) => {
      const card = document.createElement("article");
      card.className = "card";
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", `Inspect Functional Component ${fc.name}`);
      const def = fc.default_release;
      const implLabel = def
        ? `${def.implementation_name} (${def.id} v${def.version})`
        : "No default implementation";
      const statusBadge = def ? formatStatusBadge(def.functional_status) : "";

      card.innerHTML = `
        <div class="card-header">
          <div class="card-title">${escapeHtml(fc.name)}</div>
          <span class="card-version">contract v${escapeHtml(fc.contract_version)}</span>
        </div>
        <p class="card-summary">${escapeHtml(fc.summary)}</p>
        <div class="card-tags">
          <span class="tag">${escapeHtml(fc.category)}</span>
          <span class="tag">${escapeHtml(String(fc.implementation_count || 0))} uArch</span>
          <span class="tag">${escapeHtml(implLabel)}</span>
        </div>
        <div class="card-footer">
          <span class="badge badge-unreported">${escapeHtml(fc.id)}</span>
          ${statusBadge}
        </div>
      `;
      const openHandler = () => openFunctionalComponentDetails(fc.id);
      card.addEventListener("click", openHandler);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openHandler();
        }
      });
      elGrid.appendChild(card);
    });
  }

  function renderReleaseGrid(items) {
    if (!items.length) {
      elEmpty.classList.remove("hidden");
      return;
    }
    items.forEach((item) => {
      const card = document.createElement("article");
      card.className = "card";
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", `Inspect Release ${item.id} version ${item.version}`);
      const tagsHtml = (item.tags || []).slice(0, 4).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("");

      card.innerHTML = `
        <div class="card-header">
          <div class="card-title">${escapeHtml(item.id)}</div>
          <span class="card-version">v${escapeHtml(item.version)}</span>
        </div>
        <p class="card-summary">${escapeHtml(item.summary)}</p>
        <div class="card-tags">
          <span class="tag">${escapeHtml(item.category)}</span>
          <span class="tag">${escapeHtml(item.implementation)}</span>
          ${tagsHtml}
        </div>
        <div class="card-footer">
          <span class="card-version">${escapeHtml(item.key.slice(0, 12))}...</span>
          ${formatStatusBadge(item.functional_status)}
        </div>
      `;
      const openHandler = () => openReleaseDetails(item.key, item.version);
      card.addEventListener("click", openHandler);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openHandler();
        }
      });
      elGrid.appendChild(card);
    });
  }

  function renderPagination() {
    if (totalItems === 0) {
      elPageInfo.textContent = "Showing 0 of 0";
      btnPrev.disabled = true;
      btnNext.disabled = true;
      return;
    }
    const start = currentOffset + 1;
    const end = Math.min(currentOffset + pageLimit, totalItems);
    elPageInfo.textContent = `Showing ${start}-${end} of ${totalItems}`;
    btnPrev.disabled = currentOffset <= 0;
    btnNext.disabled = currentOffset + pageLimit >= totalItems;
  }

  async function fetchReleasePayload(key, version) {
    const [compRes, verRes, evRes] = await Promise.all([
      fetch(`/api/spec-catalog/v1/components/${encodeURIComponent(key)}`),
      fetch(`/api/spec-catalog/v1/components/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}`),
      fetch(`/api/spec-catalog/v1/components/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}/evidence`)
    ]);
    if (!compRes.ok || !verRes.ok) throw new Error("Failed to load release details");
    const comp = await compRes.json();
    const ver = await verRes.json();
    const ev = evRes.ok ? await evRes.json() : { items: [] };
    return { comp, ver, evidence: ev.items || [] };
  }

  async function openFunctionalComponentDetails(fcId) {
    modalDetailsTitle.textContent = `Loading ${fcId}...`;
    modalDetailsBody.innerHTML = '<div class="state-view"><div class="spinner"></div></div>';
    modalDetails.showModal();
    try {
      const fcRes = await fetch(`/api/spec-catalog/v1/functional-components/${encodeURIComponent(fcId)}`);
      if (!fcRes.ok) throw new Error(`HTTP ${fcRes.status}`);
      const fc = await fcRes.json();
      const defaultImpl = fc.implementations.find((i) => i.is_default) || fc.implementations[0];
      if (!defaultImpl) throw new Error("No uArch Implementations found");
      await renderFunctionalModal(fc, defaultImpl.id);
    } catch (err) {
      modalDetailsTitle.textContent = "Error";
      modalDetailsBody.innerHTML = `<div class="banner banner-error">${escapeHtml(err.message)}</div>`;
    }
  }

  async function renderFunctionalModal(fc, activeImplId) {
    const activeImpl = fc.implementations.find((i) => i.id === activeImplId) || fc.implementations[0];
    const rel = activeImpl.release;
    modalDetailsTitle.textContent = `${fc.name} (${fc.id})`;
    const releasePayload = await fetchReleasePayload(rel.key, rel.version);
    const contract = fc.contract || { timing: {}, parameters: [], ports: [] };
    const timing = contract.timing || {};

    const paramRows = (contract.parameters || []).map((p) => {
      const bounds = p.constraint || (p.min_value != null && p.max_value != null ? `[${p.min_value}..${p.max_value}]` : "-");
      return `<tr>
        <td><code>${escapeHtml(p.name)}</code></td>
        <td><code>${escapeHtml(p.rtl_type)}</code></td>
        <td><code>${escapeHtml(p.default_value)}</code></td>
        <td><code>${escapeHtml(bounds)}</code></td>
        <td>${escapeHtml(p.description)}</td>
      </tr>`;
    }).join("") || '<tr><td colspan="5">None</td></tr>';

    const portRows = (contract.ports || []).map((p) => `
      <tr>
        <td><code>${escapeHtml(p.name)}</code></td>
        <td><code>${escapeHtml(p.direction)}</code></td>
        <td><code>${escapeHtml(p.width_expr || "1 bit")}</code></td>
        <td>${escapeHtml(p.description)}</td>
      </tr>
    `).join("");

    const implButtonsHtml = fc.implementations.map((impl) => `
      <button type="button" class="impl-card ${impl.id === activeImpl.id ? "selected" : ""}" data-impl-id="${escapeHtml(impl.id)}">
        <div class="impl-card-header">
          <strong>${escapeHtml(impl.name)}${impl.is_default ? ' <span class="tag">Default</span>' : ""}</strong>
          ${formatStatusBadge(impl.functional_status)}
        </div>
        <div class="impl-card-meta">
          Release <code>${escapeHtml(impl.release.id)}</code> v${escapeHtml(impl.release.version)} &middot; ${escapeHtml(impl.notes)}
        </div>
      </button>
    `).join("");

    const verMeta = releasePayload.ver.metadata || {};
    const downloadUrl = `/api/spec-catalog/v1/components/${encodeURIComponent(rel.key)}/versions/${encodeURIComponent(rel.version)}/download`;
    const checks = ((releasePayload.evidence[0] || {}).report || {}).checks || [];
    const checksHtml = checks.slice(0, 6).map((c) => `
      <tr>
        <td><code>${escapeHtml(c.kind)}</code></td>
        <td>${escapeHtml(c.preset || "default")}</td>
        <td>${escapeHtml(c.status)}</td>
        <td>${escapeHtml(c.summary)}</td>
      </tr>
    `).join("") || '<tr><td colspan="4">No checks recorded</td></tr>';

    modalDetailsBody.innerHTML = `
      <div class="section-box">
        <div class="section-title">Functional Component Overview</div>
        <p>${escapeHtml(fc.summary)}</p>
        <table class="detail-meta-table">
          <tr><th>Category</th><td>${escapeHtml(fc.category)}</td></tr>
          <tr><th>Contract Version</th><td>${escapeHtml(fc.contract_version)}</td></tr>
          <tr><th>Protocol</th><td>${escapeHtml(contract.protocol || "none")}</td></tr>
          <tr><th>Latency / Throughput</th><td>${escapeHtml(timing.latency || "-")} &middot; ${escapeHtml(timing.throughput || "-")}</td></tr>
          <tr><th>Reset Behaviour</th><td>${escapeHtml(timing.reset || "-")}</td></tr>
        </table>
      </div>

      <div class="section-box">
        <div class="section-title">Interface Contract</div>
        <table class="contract-table">
          <thead><tr><th>Parameter</th><th>Type</th><th>Default</th><th>Legal Values</th><th>Description</th></tr></thead>
          <tbody>${paramRows}</tbody>
        </table>
        <table class="contract-table" style="margin-top:0.75rem;">
          <thead><tr><th>Port</th><th>Dir</th><th>Width</th><th>Description</th></tr></thead>
          <tbody>${portRows}</tbody>
        </table>
      </div>

      <div class="section-box">
        <div class="section-title">Shared Narrative Specification</div>
        <pre class="narrative-pre">${escapeHtml(fc.narrative)}</pre>
      </div>

      <div class="section-box">
        <div class="section-title">uArch Implementations (${fc.implementations.length})</div>
        <div class="impl-list">${implButtonsHtml}</div>
      </div>

      <div class="section-box">
        <div class="section-title">Selected Release: ${escapeHtml(activeImpl.name)} (${escapeHtml(rel.id)} v${escapeHtml(rel.version)})</div>
        <table class="detail-meta-table">
          <tr><th>Release Key</th><td>${escapeHtml(rel.key)}</td></tr>
          <tr><th>SHA-256</th><td>${escapeHtml(rel.package_sha256)}</td></tr>
          <tr><th>Source Revision</th><td>${escapeHtml(releasePayload.ver.source_revision_hash)}</td></tr>
          <tr><th>Licence</th><td>${escapeHtml(verMeta.licence || "Unspecified")}</td></tr>
          <tr><th>Usage Guide</th><td><pre class="narrative-pre">${escapeHtml(releasePayload.ver.usage_markdown || "")}</pre></td></tr>
        </table>
        <table class="contract-table">
          <thead><tr><th>Check</th><th>Preset</th><th>Status</th><th>Summary</th></tr></thead>
          <tbody>${checksHtml}</tbody>
        </table>
        <div class="modal-actions">
          <a href="${escapeHtml(downloadUrl)}" class="btn btn-primary" download>Download .spec Package</a>
        </div>
      </div>
    `;

    modalDetailsBody.querySelectorAll("button[data-impl-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.getAttribute("data-impl-id");
        if (nextId && nextId !== activeImpl.id) {
          void renderFunctionalModal(fc, nextId);
        }
      });
    });
  }

  async function openReleaseDetails(key, version) {
    modalDetailsTitle.textContent = `Loading v${version}...`;
    modalDetailsBody.innerHTML = '<div class="state-view"><div class="spinner"></div></div>';
    modalDetails.showModal();
    try {
      const { comp, ver, evidence } = await fetchReleasePayload(key, version);
      modalDetailsTitle.textContent = `${comp.id} (v${version})`;
      const meta = ver.metadata || {};
      const downloadUrl = `/api/spec-catalog/v1/components/${encodeURIComponent(key)}/versions/${encodeURIComponent(version)}/download`;
      const checks = ((evidence[0] || {}).report || {}).checks || [];
      const checksHtml = checks.slice(0, 6).map((c) => `
        <tr>
          <td><code>${escapeHtml(c.kind)}</code></td>
          <td>${escapeHtml(c.preset || "default")}</td>
          <td>${escapeHtml(c.status)}</td>
          <td>${escapeHtml(c.summary)}</td>
        </tr>
      `).join("") || '<tr><td colspan="4">No checks recorded</td></tr>';

      modalDetailsBody.innerHTML = `
        <div class="section-box">
          <div class="section-title">Exact Release Metadata</div>
          <table class="detail-meta-table">
            <tr><th>ID</th><td>${escapeHtml(comp.id)}</td></tr>
            <tr><th>Category</th><td>${escapeHtml(comp.category)}</td></tr>
            <tr><th>Version</th><td>${escapeHtml(version)}</td></tr>
            <tr><th>Implementation</th><td>${escapeHtml(ver.implementation)}</td></tr>
            <tr><th>Status</th><td>${formatStatusBadge(ver.functional_status)}</td></tr>
            <tr><th>Package Key</th><td>${escapeHtml(key)}</td></tr>
            <tr><th>SHA-256</th><td>${escapeHtml(ver.package_sha256)}</td></tr>
            <tr><th>Licence</th><td>${escapeHtml(meta.licence || "Unspecified")}</td></tr>
          </table>
        </div>
        <div class="section-box">
          <div class="section-title">Usage Guide</div>
          <pre class="narrative-pre">${escapeHtml(ver.usage_markdown || ver.summary || "")}</pre>
        </div>
        <div class="section-box">
          <div class="section-title">Verification Evidence (${evidence.length} record(s))</div>
          <table class="contract-table">
            <thead><tr><th>Check</th><th>Preset</th><th>Status</th><th>Summary</th></tr></thead>
            <tbody>${checksHtml}</tbody>
          </table>
        </div>
        <div class="modal-actions">
          <a href="${escapeHtml(downloadUrl)}" class="btn btn-primary" download>Download .spec Package</a>
        </div>
      `;
    } catch (err) {
      modalDetailsTitle.textContent = "Error";
      modalDetailsBody.innerHTML = `<div class="banner banner-error">${escapeHtml(err.message)}</div>`;
    }
  }

  // Event Listeners
  btnModeHierarchy.addEventListener("click", () => {
    if (!hierarchySupported || browseMode === "hierarchy") return;
    browseMode = "hierarchy";
    currentOffset = 0;
    syncModeUI();
    void loadCatalog();
  });

  btnModeReleases.addEventListener("click", () => {
    if (browseMode === "releases") return;
    browseMode = "releases";
    currentOffset = 0;
    syncModeUI();
    void loadCatalog();
  });

  elSearch.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = elSearch.value.trim();
      currentOffset = 0;
      void loadCatalog();
    }, 200);
  });

  elCategory.addEventListener("change", () => {
    selectedCategory = elCategory.value;
    currentOffset = 0;
    void loadCatalog();
  });

  elStatusFilter.addEventListener("change", () => {
    selectedStatus = elStatusFilter.value;
    currentOffset = 0;
    void loadCatalog();
  });

  btnPrev.addEventListener("click", () => {
    if (currentOffset > 0) {
      currentOffset = Math.max(0, currentOffset - pageLimit);
      void loadCatalog();
    }
  });

  btnNext.addEventListener("click", () => {
    if (currentOffset + pageLimit < totalItems) {
      currentOffset += pageLimit;
      void loadCatalog();
    }
  });

  btnCloseDetails.addEventListener("click", () => modalDetails.close());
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
      if (res.status === 201) {
        uploadFeedback.className = "feedback-box success";
        uploadFeedback.textContent = `Successfully published ${data.version.id} version ${data.version.version}!`;
        setTimeout(() => {
          modalUpload.close();
          void loadCatalog();
        }, 1000);
      } else if (res.status === 200) {
        uploadFeedback.className = "feedback-box success";
        uploadFeedback.textContent = `Identical package already exists: ${data.version.id} version ${data.version.version}.`;
        setTimeout(() => {
          modalUpload.close();
          void loadCatalog();
        }, 1000);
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
    if (e.key === "Escape") {
      if (modalDetails.open) modalDetails.close();
      if (modalUpload.open) modalUpload.close();
    }
  });

  // Initialization
  async function init() {
    await checkHealth();
    await loadCapabilities();
    await loadCatalog();
    setInterval(checkHealth, 15000);
  }
  void init();
})();
