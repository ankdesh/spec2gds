#!/usr/bin/env bash
# Run complementary test tiers; preserve the existing per-project full suites.
set -euo pipefail

PROJECT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${PROJECT_ROOT}"

# Named profiles and custom suite selections use the unified dependency-aware runner.
case "${1:-}" in
  fast|browser-smoke|live-smoke|focused-live|assistant-comprehensive|integration|release|regression|custom|--suite|--list-suites)
    exec python3 "${PROJECT_ROOT}/scripts/test_profiles.py" "$@"
    ;;
esac

tier="fundamental"
dry_run=false
browser_tests=true
if [[ "${1:-}" == fundamental || "${1:-}" == extensive || "${1:-}" == all ]]; then
  tier="$1"
  shift
fi
for option in "$@"; do
  case "${option}" in
    --dry-run) dry_run=true ;;
    --no-browser) browser_tests=false ;;
    --help|-h)
      cat <<'HELP'
Usage: scripts/test-all.sh <profile> [options]
       scripts/test-all.sh --suite <suite_ids> [options]
       scripts/test-all.sh --list-suites
       scripts/test-all.sh [fundamental|extensive|all] [--no-browser] [--dry-run]

Unified profiles (all emit unified summary.html + summary.json under temp/TEMP_tests-*):
  fast                     Routine deterministic Python, JavaScript, fixture, and schema checks.
  browser-smoke            Tagged (@smoke) Spec Editor and Circuit Designer checks with real services.
  live-smoke               Three short live model checks (Amazon Bedrock by default).
  focused-live             Live AWS Bedrock evaluation of the 35-case multi-turn E2E focused lists.
  assistant-comprehensive  Comprehensive 79-case AI Assistant capability & integration suite.
  integration              Affected real-service/API, Harness, browser, and Activity checks (--scope).
  release                  Deterministic release regression without live model calls.
  regression               Full deterministic regression and broader repeated live evaluation.

Selection & assistant-suite options:
  --suite <ids>               Run specific suite ID(s) with dependencies (see --list-suites).
  --scope <scopes>            Integration scopes: spec, circuit, assistant, verification, activities, shared, all.
  --provider <name>           Model provider for assistant-comprehensive: amazon-bedrock (default) or openai.
  --model <name>              Model override for assistant-comprehensive or focused-live.
  --category <csv>            Capability categories (e.g. editor_integration,circuit_integration).
  --domain <csv>              Capability domains: unbound, spec, circuit, cross_app.
  --track <ui|headless>       Filter assistant-comprehensive or focused-live to ui or headless.
  --tag <csv>                 Capability tags (e.g. smoke, core, drift, rtl).
  --case <csv>                Specific case ID(s) for assistant-comprehensive or focused-live.
  --list <csv>                Focused-live lists (default: list1,list2,list3).
  --repeats <n>               Repeat count for assistant-comprehensive or focused-live.
  --catalog-only              Build unified capability HTML report without calling any model.
  --baseline <report.json>    Compare capability results against an earlier report.json.
  --headed                    Run Playwright Chromium headed for UI checks.
  --coverage                  Collect code coverage on supported unit/service checks.
  --output <dir>              Target empty directory under temp/ for reports and evidence.
  --dry-run                   Print selected suites and prerequisites without running checks.

Legacy shell tiers: fundamental, extensive, all (with --no-browser, --dry-run).
See docs/testing-strategy.md and docs/ai-assistant-capability-suite.md for details.
HELP
      exit 0 ;;
    *) echo "Unknown argument: ${option}. Use --help." >&2; exit 2 ;;
  esac
done

failed_checks=()
started_at=$SECONDS
run_check() {
  local label="$1" result
  shift
  printf '\n>>> %s\n' "${label}"
  printf '    '
  printf '%q ' "$@"
  printf '\n'
  if "${dry_run}"; then return 0; fi
  if "$@"; then return 0; else result=$?; fi
  failed_checks+=("${label} (exit ${result})")
  return "${result}"
}

run_fundamental() {
  run_check "Python fundamentals" uv run --no-sync python -m pytest -q --strict-markers \
    tests testplan-service/tests --ignore=tests/test_tutorials.py -m 'not extensive' || true
  run_check "Circuit Designer units" npm --prefix circuit-designer test || true
  run_check "Assistant units" npm --prefix ai-assistant test || true
}

run_extensive() {
  local assistant_ready=false
  # CLI and Harness checks consume built Assistant code.
  if run_check "Build Assistant" npm --prefix ai-assistant run build; then
    assistant_ready=true
    run_check "Python extensive" uv run --no-sync python -m pytest -q --strict-markers \
      tests testplan-service/tests --ignore=tests/test_tutorials.py -m extensive || true
    run_check "Harness integration" npm --prefix ai-assistant run test:harness || true
  else
    echo "Skipping dependent Python/Assistant checks because the Assistant build failed." >&2
  fi
  if "${browser_tests}"; then
    if run_check "Build Circuit Designer and editor" npm --prefix circuit-designer run build; then
      run_check "Circuit Designer browser" npm --prefix circuit-designer run test:e2e || true
      run_check "Spec Editor browser" npm --prefix circuit-designer run test:e2e:editor || true
      # Reuse the React/Playwright dependencies and Chromium installed by setup.
      if "${assistant_ready}"; then
        run_check "Assistant browser" env \
          "AI_ASSISTANT_UI_TEST_DEPS=${AI_ASSISTANT_UI_TEST_DEPS:-${ASSISTANT_UI_TEST_DEPS:-${PROJECT_ROOT}/circuit-designer}}" \
          "PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-${PROJECT_ROOT}/circuit-designer/.playwright-browsers}" \
          npm --prefix ai-assistant run test:ui || true
      fi
    else
      echo "Skipping browser checks because the frontend build failed." >&2
    fi
  fi
}

if [[ "${tier}" == fundamental || "${tier}" == all ]]; then run_fundamental; fi
if [[ "${tier}" == extensive || "${tier}" == all ]]; then run_extensive; fi

if (( ${#failed_checks[@]} )); then
  printf '\nFailed checks:\n'
  printf '  - %s\n' "${failed_checks[@]}"
  exit 1
fi
if "${dry_run}"; then
  printf '\nDry run complete; no checks executed.\n'
else
  printf '\n%s tier passed in %s seconds.\n' "${tier}" "$((SECONDS - started_at))"
fi
