#!/usr/bin/env bash
# Manual release to Cloud Run: stage backend/ the way a branch trigger would
# see the repository, then run backend/cloudbuild.yaml.
#
#   scripts/cloudrun_deploy.sh testing|production
#
# Deploy from a clean checkout of the matching branch; the image is tagged
# with the commit it was built from.
set -euo pipefail

ENVIRONMENT=${1:?testing|production}
ROOT=$(git rev-parse --show-toplevel)
TAG=$(git -C "$ROOT" rev-parse --short HEAD)
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/backend"
rsync -a --exclude '.venv' --exclude '.env' --exclude '.env.*' --exclude '__pycache__' \
  --exclude '.mypy_cache' --exclude '.pytest_cache' --exclude '.ruff_cache' \
  "$ROOT/backend/" "$STAGE/backend/"

gcloud builds submit "$STAGE" --project "photopilot-$ENVIRONMENT" --region us-west1 \
  --config "$STAGE/backend/cloudbuild.yaml" --substitutions "_TAG=$TAG"
