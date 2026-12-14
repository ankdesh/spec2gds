"""Tests for the standalone Spec Catalog hierarchical Web UI and API status filters."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi.testclient import TestClient
from spec_catalog_service.catalog.authoring import build_component_spec
from spec_catalog_service.catalog.components.phase1 import (
    BARREL_SHIFT_DEF,
    DEMUX_DEF,
    MUX_DEF,
    REGISTER_DEF,
)
from spec_catalog_service.catalog.schemas import (
    CheckRecord,
    EvidenceRecordV1,
    compute_sha256,
    serialize_canonical_evidence_bytes,
)
from spec_catalog_service.http.service import create_app

from spec2gds.spec.spec_format.ir import SpecRevision


def _extract_status_option_values(html: str) -> list[str]:
    match = re.search(r'<select[^>]*id="select-status"[^>]*>(.*?)</select>', html, re.DOTALL)
    assert match is not None, "Missing #select-status dropdown in index.html"
    return re.findall(r'<option\s+value="([^"]*)"', match.group(1))


def test_static_ui_serves_hierarchical_split_pane_and_status_values(tmp_path: Path) -> None:
    lib_root = tmp_path / "catalog"
    lib_root.mkdir()
    client = TestClient(create_app(library_root=lib_root, state_dir=tmp_path / "state"))

    res_html = client.get("/")
    assert res_html.status_code == 200
    html = res_html.text

    # Hierarchical split-pane controls and inline workspace present
    for marker in (
        'class="catalog-shell"',
        'class="catalog-sidebar"',
        'id="catalog-tree"',
        'id="detail-workspace"',
        'id="detail-content"',
        'id="btn-mode-hierarchy"',
        'id="btn-mode-releases"',
        'id="btn-expand-all"',
        'id="btn-collapse-all"',
        'id="modal-upload"',
        'id="btn-upload"',
    ):
        assert marker in html, f"Expected {marker} in index.html"

    # Flat grid and browsing details modal replaced by inline workspace
    assert 'id="components-grid"' not in html
    assert 'id="modal-details"' not in html

    # Status filter values match backend API values exactly
    option_values = _extract_status_option_values(html)
    assert option_values == [
        "",
        "reported_pass",
        "reported_fail",
        "reported_incomplete",
        "unreported",
    ]

    res_js = client.get("/app.js")
    assert res_js.status_code == 200
    js = res_js.text
    for js_marker in (
        "/api/spec-catalog/v1/functional-components",
        "/api/spec-catalog/v1/components",
        "renderMarkdown",
        "sanitizeHref",
        "reported_passing",
        "reported_failing",
        "reported_pass",
        "reported_fail",
    ):
        assert js_marker in js, f"Expected {js_marker} in app.js"

    res_css = client.get("/style.css")
    assert res_css.status_code == 200
    css = res_css.text
    for css_marker in (".catalog-shell", ".catalog-sidebar", ".detail-workspace", ".impl-card", ".markdown-body"):
        assert css_marker in css, f"Expected {css_marker} in style.css"


def test_components_api_supports_all_ui_functional_status_filters(tmp_path: Path) -> None:
    lib_root = tmp_path / "catalog"
    lib_root.mkdir()
    client = TestClient(create_app(library_root=lib_root, state_dir=tmp_path / "state"))

    def upload_and_submit(comp_def, checks: list[CheckRecord] | None) -> str:
        pkg = build_component_spec(comp_def)
        raw = pkg.to_bytes()
        res_up = client.post(
            "/api/spec-catalog/v1/uploads",
            files={"file": (f"{comp_def.id}.spec", raw, "application/zip")},
        )
        assert res_up.status_code == 201
        release = res_up.json()["version"]
        if checks is not None:
            rev = SpecRevision.from_package(pkg)
            ev = EvidenceRecordV1(
                schema_version=1,
                package_sha256=compute_sha256(raw),
                source_revision_hash=rev.source_revision_hash,
                root=rev.components[0].ref,
                runner_commit="0" * 40,
                tools={"python": "3.12.3"},
                presets=comp_def.presets,
                checks=checks,
                limitations=[],
                created_at="2026-12-14T00:00:00Z",
            )
            ev_bytes = serialize_canonical_evidence_bytes(ev.model_dump(mode="json"))
            res_ev = client.post(
                f"/api/spec-catalog/v1/components/{release['key']}/versions/{release['version']}/evidence",
                content=ev_bytes,
                headers={"Content-Type": "application/json"},
            )
            assert res_ev.status_code == 201
        return comp_def.id

    # 1. unreported
    unreported_id = upload_and_submit(MUX_DEF, None)

    # 2. reported_incomplete (missing determinism & preset checks)
    incomplete_id = upload_and_submit(
        REGISTER_DEF,
        [CheckRecord(kind="package", preset=None, status="pass", seed=None, summary="ok")],
    )

    # 3. reported_fail
    fail_id = upload_and_submit(
        DEMUX_DEF,
        [
            CheckRecord(kind="package", preset=None, status="pass", seed=None, summary="ok"),
            CheckRecord(kind="simulation", preset="default", status="fail", seed=1, summary="mismatch"),
        ],
    )

    # 4. reported_pass (all base + all declared presets pass)
    pass_checks = [
        CheckRecord(kind="package", preset=None, status="pass", seed=None, summary="ok"),
        CheckRecord(kind="implementation", preset=None, status="pass", seed=None, summary="ok"),
        CheckRecord(kind="determinism", preset=None, status="pass", seed=None, summary="ok"),
    ]
    for preset_name in BARREL_SHIFT_DEF.presets:
        for kind in ("parameter_validation", "lint", "simulation"):
            pass_checks.append(
                CheckRecord(kind=kind, preset=preset_name, status="pass", seed=None, summary="ok")
            )
    pass_id = upload_and_submit(BARREL_SHIFT_DEF, pass_checks)

    expected = {
        "unreported": unreported_id,
        "reported_incomplete": incomplete_id,
        "reported_fail": fail_id,
        "reported_pass": pass_id,
    }
    for status_value, comp_id in expected.items():
        res = client.get(f"/api/spec-catalog/v1/components?functional_status={status_value}")
        assert res.status_code == 200
        ids = [item["id"] for item in res.json()["items"]]
        assert ids == [comp_id], f"Expected {comp_id} for functional_status={status_value}, got {ids}"


def test_static_ui_markdown_links_do_not_double_escape_and_sanitize_xss() -> None:
    import shutil
    import subprocess

    node_bin = shutil.which("node")
    if node_bin is None:
        return

    app_js_path = Path(__file__).resolve().parents[1] / "src/spec_catalog_service/http/static/app.js"
    script = """
const fs = require("node:fs");
const assert = require("node:assert/strict");
const dummyEl = () => ({
  addEventListener() {},
  setAttribute() {},
  classList: { add() {}, remove() {} },
  style: {},
  innerHTML: "",
  textContent: "",
  value: ""
});
globalThis.__SPEC_CATALOG_SKIP_INIT = true;
globalThis.document = {
  getElementById: dummyEl,
  addEventListener() {}
};
eval(fs.readFileSync(process.argv[1], "utf8"));
const { renderMarkdown, normalizeStatus } = globalThis.__specCatalogUi;

const linkOut = renderMarkdown("See [docs](https://example.com/?a=1&b=2) and a_i + b_i");
assert.ok(linkOut.includes('href="https://example.com/?a=1&amp;b=2"'), linkOut);
assert.ok(!linkOut.includes("&amp;amp;"), linkOut);
assert.ok(!linkOut.includes("<em>"), linkOut);

const xssOut = renderMarkdown("<script>alert(1)</script> [click](javascript:alert(1))");
assert.ok(!xssOut.includes("<script>"), xssOut);
assert.ok(!xssOut.includes("javascript:"), xssOut);
assert.ok(xssOut.includes("&lt;script&gt;"), xssOut);

assert.equal(normalizeStatus("reported_passing"), "reported_pass");
assert.equal(normalizeStatus("reported_failing"), "reported_fail");
"""
    proc = subprocess.run(
        [node_bin, "-e", script, str(app_js_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"Node UI check failed: {proc.stderr}\n{proc.stdout}"

