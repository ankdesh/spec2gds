"""Check that HTML reports retain real outcomes and exclude implementation data."""

from html.parser import HTMLParser

from scripts import test_profiles as runner
from scripts.test_report import render_report


class ReportContent(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.text = []

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)

    def handle_data(self, data):
        self.text.append(data)


def report_content(html):
    parser = ReportContent()
    parser.feed(html)
    return parser


def test_report_explains_failed_live_check_and_omits_raw_metadata(tmp_path):
    path = tmp_path / "live-wire-range"
    path.mkdir()
    (path / "command.log").write_text("ExpectError: Timeout 90000ms exceeded while waiting on the predicate")
    report = {"profile": "fast", "status": "failed", "schema_version": "private-schema",
              "source_revision": "private-source-hash", "versions": {"node": "private-version"},
              "suites": [
                  {"id": "build-assistant", "status": "passed", "duration_seconds": 12},
                  {"id": "live-wire-range", "status": "failed", "duration_seconds": 90,
                   "command": ["private-command"], "output": "private-output-path"},
              ]}
    html = render_report(report, tmp_path)
    parsed = report_content(html)
    text = " ".join(parsed.text)
    assert parsed.tags.count("table") == 2
    assert '<p class="brand">spec2hw</p>' in html
    assert "Live model: change a wire range" in text
    assert "Timed out after 1 min 30 sec" in text
    assert "Build AI Assistant" in text
    assert "1 min 42 sec" in text
    for hidden in ("private-schema", "private-source-hash", "private-version", "private-command",
                   "private-output-path", "ExpectError", "live-wire-range"):
        assert hidden not in html


def test_incomplete_results_are_not_presented_as_passed(tmp_path):
    report = {"profile": "fast", "status": "incomplete", "suites": [
        {"id": "live-description", "status": "unverified",
         "reason": "OPENAI_API_KEY is unavailable; no live inference was performed."},
        {"id": "hardware-extensive", "status": "unverified",
         "reason": "Required hardware tool verilator is unavailable."},
    ]}
    html = render_report(report, tmp_path)
    assert "Live model access is not configured." in html
    assert "Verilator 5.x is required" in html
    assert "This run is incomplete." in html
    assert 'class="status passed"' not in html
    assert "OPENAI_API_KEY" not in html


def test_report_escapes_untrusted_text_without_executable_content(tmp_path):
    html = render_report({"profile": "fast", "status": "failed", "suites": [
        {"id": '<img src=x onerror="alert(1)">', "status": "failed"},
    ], "coverage_gaps": ["<script>alert(2)</script>"]}, tmp_path)
    parsed = report_content(html)
    assert "script" not in parsed.tags
    assert "img" not in parsed.tags
    assert "&lt;" in html


def test_running_and_skipped_checks_keep_their_limits_visible(tmp_path):
    html = render_report({"profile": "integration", "status": "running", "suites": [
        {"id": "activity-api", "status": "passed", "duration_seconds": 2,
         "skipped": [{"message": "Optional tool absent"}]},
    ]}, tmp_path)
    assert "In progress" in html
    assert "1 optional check did not run" in html
    assert "outside this result" in html


def test_report_writer_redacts_secrets_and_generates_both_formats(tmp_path):
    report = {"profile": "fast", "status": "passed", "suites": [],
              "coverage_gaps": ["private-report-key"]}
    runner.write_reports(report, tmp_path, {"OPENAI_API_KEY": "private-report-key"})
    for filename in ("summary.html", "summary.json"):
        contents = (tmp_path / filename).read_text()
        assert "private-report-key" not in contents
        assert "[REDACTED]" in contents


def test_capability_case_and_measurement_tables_keep_limits_and_escape_names(tmp_path):
    html = render_report({"profile": "integration", "capability_matrix": True, "suites": [
        {"id": "e2e-spec", "status": "passed", "evidence": "real-services", "cases": [
            {"name": "@smoke creates a Component <script>unsafe</script>", "status": "passed", "duration_seconds": 1},
        ], "code_coverage": [{"name": "Spec service", "lines": 70, "branches": None, "note": "Untested source included."}]},
    ]}, tmp_path)
    content = report_content(html)
    assert "script" not in content.tags
    assert content.tags.count("table") == 5
    assert "Capability coverage" in html and "Individual checks" in html
    assert "Code coverage diagnostics" in html and "Not measured" in html
    assert "Some mapped behaviours did not run" in html
    assert "@smoke" not in html


def test_individual_case_labels_omit_diagnostic_parameter_values(tmp_path):
    html = render_report({"profile": "fast", "suites": [{
        "id": "python-fast", "status": "passed", "cases": [
            {"name": "test_source_integrity[sha256:private-diagnostic-hash]", "status": "passed"},
        ],
    }]}, tmp_path)
    assert "source integrity" in html
    assert "private-diagnostic-hash" not in html


def test_unified_triage_table_renders_expectation_and_failure_meaning(tmp_path):
    html = render_report({"profile": "assistant-comprehensive", "status": "failed", "suites": [{
        "id": "assistant-comprehensive", "status": "failed", "duration_seconds": 4,
        "cases": [{
            "id": "CAP-INT-SE-01",
            "name": "CAP-INT-SE-01",
            "status": "failed",
            "duration_seconds": 4,
            "track": "ui",
            "domain": "cross_app",
            "category": "editor_integration",
            "expectation_status": "drift_suspected",
            "triage_bucket": "expectation_or_contract_drift",
            "failure_cues": ["ui_contract_mismatch", "expectation_drift"],
            "what_it_tests": "Spec Editor header AI Assistant launch checks AS-29 wording.",
            "expected_behavior": "Notice does not call writable conversation read-only.",
            "actual_outcome": "Toast displayed read-only AI Assistant chat.",
            "failure_meaning": "Confirmed AS-29 vs App.tsx UI wording drift.",
            "debugging_hints": "Inspect App.tsx#L617.",
            "reevaluation_trigger": "Fixing App.tsx or updating AS-29.",
            "evidence_dir": "temp/TEMP_cap/CAP-INT-SE-01/repeat_1",
            "steps": 2,
            "input_tokens": 120,
            "output_tokens": 45,
        }],
    }]}, tmp_path)
    parsed = report_content(html)
    assert "script" not in parsed.tags
    assert "Unified capability" in html and "Failures &amp; suspected drift" in html
    for heading in ("What It Was Supposed to Test", "Expected Behavior", "What Failure Means", "Debug &amp; Re-evaluation"):
        assert heading in html
    assert "Confirmed AS-29 vs App.tsx UI wording drift." in html
    assert "Drift suspected" in html
