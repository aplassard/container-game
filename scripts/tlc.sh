#!/usr/bin/env bash
# Model-check every TLA+ spec in specs/ with its committed config(s).
#
#   scripts/tlc.sh            # check all models
#   scripts/tlc.sh BankAuction  # only models whose name starts with this
#
# Uses $TLA_JAR if set; otherwise downloads the pinned tla2tools.jar into
# ${TLA_CACHE_DIR:-$HOME/.cache/tla} and verifies its sha256.
# Exits non-zero if any model fails (violation, parse error, TLC error).
set -euo pipefail

TLA_VERSION="v1.7.4"
TLA_SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
TLA_URL="https://github.com/tlaplus/tlaplus/releases/download/${TLA_VERSION}/tla2tools.jar"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPECS="$ROOT/specs"

# spec:cfg[:expect] entries, in the order they are checked. `expect` is
# empty (the model must pass) or "liveness-violation" (a deliberate negative
# check, see specs/README.md: the whole state space must be explored with no
# safety violation, and TLC must then report a temporal-property violation;
# the cfg lists only the one liveness property that is expected to fail).
MODELS=(
  "ActionSubmit:ActionSubmit.cfg"
  "ActionSubmit:ActionSubmit_actions.cfg"
  "ActionSubmit:ActionSubmit_nodeadline.cfg:liveness-violation"
  "ActionSubmit:ActionSubmit_idle.cfg"
  "DeliveryAuction:DeliveryAuction.cfg"
  "DeliveryAuction:DeliveryAuction_4p.cfg"
  "BankAuction:BankAuction.cfg"
  "BankAuction:BankAuction_default.cfg"
  "BankAuction:BankAuction_seize.cfg"
  "BankAuction:BankAuction_endless.cfg"
  "BankAuction:BankAuction_5p.cfg"
)

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

if [[ -n "${TLA_JAR:-}" ]]; then
  JAR="$TLA_JAR"
  [[ -f "$JAR" ]] || { echo "TLA_JAR=$JAR does not exist" >&2; exit 2; }
else
  CACHE="${TLA_CACHE_DIR:-$HOME/.cache/tla}"
  JAR="$CACHE/tla2tools-${TLA_VERSION}.jar"
  if [[ ! -f "$JAR" ]]; then
    mkdir -p "$CACHE"
    echo "Downloading tla2tools.jar ${TLA_VERSION} ..."
    curl -fsSL --retry 3 -o "$JAR.part" "$TLA_URL"
    mv "$JAR.part" "$JAR"
  fi
fi
actual="$(sha256_of "$JAR")"
if [[ "$actual" != "$TLA_SHA256" ]]; then
  echo "sha256 mismatch for $JAR: got $actual, want $TLA_SHA256" >&2
  [[ -z "${TLA_JAR:-}" ]] && rm -f "$JAR"
  exit 2
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

filter="${1:-}"
failed=0
matched=0
summary=()
for entry in "${MODELS[@]}"; do
  IFS=: read -r spec cfg expect <<<"$entry"
  [[ -n "$filter" && "$spec" != "$filter"* && "${cfg%.cfg}" != "$filter"* ]] && continue
  matched=$((matched + 1))
  name="${cfg%.cfg}"
  log="$WORK/$name.log"
  echo "=== $name ($spec.tla, $cfg)"
  start=$(date +%s)
  set +e
  ( cd "$SPECS" && java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
      -workers auto -cleanup -metadir "$WORK/states-$name" \
      -config "$cfg" "$spec.tla" ) >"$log" 2>&1
  rc=$?
  set -e
  secs=$(( $(date +%s) - start ))
  states="$(grep -Eo '[0-9,]+ distinct states found' "$log" | tail -1 | cut -d' ' -f1 || true)"
  depth="$(grep -Eo 'depth of the complete state graph search is [0-9]+' "$log" | grep -Eo '[0-9]+$' || true)"
  if [[ -z "$expect" ]] && [[ $rc -eq 0 ]] && grep -q "Model checking completed. No error has been found." "$log"; then
    summary+=("PASS  $name: ${states:-?} distinct states, depth ${depth:-?}, ${secs}s")
  elif [[ "$expect" == "liveness-violation" ]] && [[ $rc -ne 0 ]] \
       && grep -q "Temporal properties were violated" "$log" \
       && grep -q "temporal properties for the complete state space" "$log" \
       && ! grep -Eq "Invariant .* is violated|Action property .* is violated|rror: (Parsing|TLC threw)" "$log"; then
    summary+=("PASS  $name: liveness violated as expected (${secs}s)")
  else
    failed=1
    summary+=("FAIL  $name (exit $rc, ${secs}s)")
    grep -v '^Picked up JAVA_TOOL_OPTIONS' "$log" | sed -n '/Error\|violated\|rror:/,$p' | head -200
  fi
  echo "${summary[-1]}"
done

if [[ $matched -eq 0 ]]; then
  echo "No model matches filter '$filter'" >&2
  exit 2
fi

echo
echo "Summary:"
printf '  %s\n' "${summary[@]}"
exit $failed
