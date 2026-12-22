#!/usr/bin/env bash
# Bootstrap Secret + optional Argo Application, then kick an image build.
# Preferred day-to-day path: push to main and let OpenShift GitOps sync.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROJECT="${PROJECT:-court-booker}"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
REGISTER_ARGO="${REGISTER_ARGO:-true}"

if ! oc whoami >/dev/null 2>&1; then
  echo "oc is not logged in" >&2
  exit 1
fi

oc create namespace "$PROJECT" --dry-run=client -o yaml | oc apply -f -
oc project "$PROJECT" >/dev/null
echo "Project: $(oc project -q)"

if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a
  # shellcheck disable=SC1091
  source "$ENV_FILE"
  set +a
fi

if [[ -z "${COURTRESERVE_EMAIL:-}" || -z "${COURTRESERVE_PASSWORD:-}" ]]; then
  echo "Set COURTRESERVE_EMAIL and COURTRESERVE_PASSWORD (e.g. in $ENV_FILE)" >&2
  exit 1
fi

oc create secret generic court-booker-creds \
  --from-literal=COURTRESERVE_EMAIL="$COURTRESERVE_EMAIL" \
  --from-literal=COURTRESERVE_PASSWORD="$COURTRESERVE_PASSWORD" \
  --dry-run=client -o yaml | oc apply -f -

if [[ "$REGISTER_ARGO" == "true" ]]; then
  oc apply -f "$ROOT/deploy/argocd/application.yaml"
  echo "Waiting for Argo CD Application to sync…"
  for _ in $(seq 1 60); do
    SYNC=$(oc get application court-booker -n openshift-gitops -o jsonpath='{.status.sync.status}' 2>/dev/null || echo "")
    HEALTH=$(oc get application court-booker -n openshift-gitops -o jsonpath='{.status.health.status}' 2>/dev/null || echo "")
    echo "  sync=$SYNC health=$HEALTH"
    if [[ "$SYNC" == "Synced" ]]; then break; fi
    sleep 5
  done
else
  oc apply -k "$ROOT/deploy/openshift"
fi

echo "Starting Git-source build…"
oc start-build court-booker --follow --wait || \
  oc start-build court-booker --from-dir="$ROOT" --follow --wait

oc rollout status deployment/court-booker --timeout=300s || true

echo
echo "UI:    https://$(oc get route court-booker -o jsonpath='{.spec.host}')"
echo "noVNC: https://$(oc get route court-booker-novnc -o jsonpath='{.spec.host}')/vnc.html"
echo
echo "Argo:  oc get application court-booker -n openshift-gitops"
echo "Bootstrap login:"
echo "  1. Open noVNC URL above → Connect"
echo "  2. oc exec -it deploy/court-booker -- env HEADLESS=false DISPLAY=:99 node dist/bootstrap-login.js"
echo "  3. Clear Cloudflare in noVNC, then confirm Connected + Refresh on the UI Route."
