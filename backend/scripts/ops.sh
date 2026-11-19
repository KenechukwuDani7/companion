#!/usr/bin/env bash
# Runs a task in the Cloud Run job companion-ops (server-side AWS and Gmail access; needs only your Google login)
# and prints its log.   scripts/ops.sh inbox-dry-run | sync | bench-hard [model,model] [runs]
set -euo pipefail
TASK="${1:?usage: ops.sh <task> [args...]}"
C=(--region us-east4 --configuration companion --quiet)
ARGS="dist/ops.js"; for a in "$@"; do ARGS="$ARGS;$a"; done   # ';' delimiter so model lists can contain commas
EXEC=$(gcloud run jobs execute companion-ops "${C[@]}" --args="^;^${ARGS}" --wait --format='value(metadata.name)')
echo "execution: $EXEC"
sleep 5
gcloud logging read "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"companion-ops\" AND labels.\"run.googleapis.com/execution_name\"=\"$EXEC\"" \
  --configuration companion --quiet --order=asc --limit 200 --format=json \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const e of JSON.parse(s)){const p=e.jsonPayload;if(!p){if(e.textPayload)console.log(e.textPayload);continue}const {message,severity,...rest}=p;console.log(`== ${message}`);if(Object.keys(rest).length)console.log(JSON.stringify(rest,null,1))}})'
