#!/usr/bin/env bash
# One-time (and safe to re-run) creation of a PhotoPilot environment on Cloud Run:
# the API service, the migrate and gc jobs, and the hourly gc schedule.
#
#   scripts/cloudrun_setup.sh testing|production IMAGE VARS_YAML
#
# Secrets must already be in Secret Manager (`scripts/cloudrun_load_env.py`).
# See plan/18-cloud-run-migration.md for why each setting has its value.
set -euo pipefail

ENVIRONMENT=${1:?testing|production}
IMAGE=${2:?image}
VARS=${3:?vars yaml}
PROJECT=photopilot-$ENVIRONMENT
REGION=us-west1
RUN_SA=photopilot-run@$PROJECT.iam.gserviceaccount.com
SCHED_SA=photopilot-scheduler@$PROJECT.iam.gserviceaccount.com

# photopilot-gemini-api-key -> PHOTOPILOT_GEMINI_API_KEY=photopilot-gemini-api-key:latest
SECRETS=$(gcloud secrets list --project "$PROJECT" --format='value(name)' |
  awk '{ n=toupper($0); gsub("-","_",n); printf "%s%s=%s:latest", (NR>1?",":""), n, $0 }')

COMMON=(--project "$PROJECT" --region "$REGION" --image "$IMAGE"
  --service-account "$RUN_SA" --env-vars-file "$VARS" --set-secrets "$SECRETS"
  --memory 2Gi --cpu 1)

# One-off tasks reuse the exact image and configuration, with their own command.
gcloud run jobs deploy photopilot-migrate "${COMMON[@]}" \
  --command alembic --args upgrade,head --max-retries 0 --task-timeout 600
gcloud run jobs deploy photopilot-gc "${COMMON[@]}" \
  --command python --args=-m,app.cli,gc --max-retries 0 --task-timeout 900

# Migrate before the service ever starts, as the release step does.
gcloud run jobs execute photopilot-migrate --project "$PROJECT" --region "$REGION" --wait

gcloud run deploy photopilot-api "${COMMON[@]}" \
  --allow-unauthenticated --no-cpu-throttling \
  --min-instances 1 --max-instances 1 --timeout 300 \
  --startup-probe 'httpGet.path=/health,initialDelaySeconds=5,periodSeconds=5,timeoutSeconds=4,failureThreshold=24' \
  --liveness-probe 'httpGet.path=/health,periodSeconds=30,timeoutSeconds=5,failureThreshold=3'

# Hourly retention sweep at :17, same as the Railway cron.
gcloud run jobs add-iam-policy-binding photopilot-gc --project "$PROJECT" --region "$REGION" \
  --member "serviceAccount:$SCHED_SA" --role roles/run.invoker >/dev/null
URI="https://$REGION-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/$PROJECT/jobs/photopilot-gc:run"
if gcloud scheduler jobs describe photopilot-gc --project "$PROJECT" --location "$REGION" >/dev/null 2>&1; then
  VERB=update
else
  VERB=create
fi
gcloud scheduler jobs "$VERB" http photopilot-gc --project "$PROJECT" --location "$REGION" \
  --schedule '17 * * * *' --time-zone Etc/UTC --http-method POST --uri "$URI" \
  --oauth-service-account-email "$SCHED_SA"

gcloud run services describe photopilot-api --project "$PROJECT" --region "$REGION" \
  --format 'value(status.url)'
