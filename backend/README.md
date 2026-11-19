# Companion backend

TypeScript on Node 22, deployed to Cloud Run (`ichaka-companion`, us-east4). AI runs on AWS Bedrock in us-east-1:
Kimi K3.1 for typed chat, voice thinking and inbox sorting; Nova 2 Sonic for listening and speaking; Gemma 4 (NVIDIA) with a Llama 4 Maverick fallback for meal photos. Data lives in Firestore.

## Layout

| Path | What it is |
|---|---|
| `src/index.ts` | Production entry point (Firestore, Firebase Auth, federated AWS credentials) |
| `src/server.ts` | HTTP routes and the `/v1/voice` WebSocket upgrade |
| `src/tools/registry.ts` | The assistant's tools, shared by chat and voice. Write tools only create proposals |
| `src/assistant/` | System prompt, typed-chat tool loop (Bedrock Converse) |
| `src/voice/` | Sonic session (`sonic.ts`) and the phone relay (`relay.ts`, protocol documented at the top) |
| `src/data/` | Data types, Firestore repo, in-memory repo for tests |
| `src/aws.ts` | AWS credentials: federation on Cloud Run, default chain locally |
| `scripts/` | Local dev server, voice test client, spikes. Not deployed |

## API

All `/v1` routes need `Authorization: Bearer <Firebase ID token>` from the owner (`OWNER_UID`).

| Route | Purpose |
|---|---|
| `GET /health` | No auth. The app calls it on open to wake the instance. (Not `/healthz`: Cloud Run reserves paths ending in "z") |
| `POST /v1/chat` | `{messages:[{role:"user"|"assistant", text}]}` → `{reply, proposals, toolCalls, usage, steps}` |
| `GET /v1/proposals?status=pending` | Apply cards |
| `POST /v1/proposals/:id/apply` | Apply a change. A second tap returns 409 |
| `POST /v1/proposals/:id/dismiss` | Dismiss it |
| `WS /v1/voice` | Live voice. Protocol at the top of `src/voice/relay.ts` |
| `POST /v1/sync` | Read new mail in both inboxes and OPay (the app calls it on open) |
| `GET /v1/inbox`, `POST /v1/inbox/:id/done` | Sorted mail, mark done |
| `GET /v1/today/cards` | Jobber AI spend, jobs to apply for, open counts |
| `POST /internal/gmail-push` | Pub/Sub push from Gmail. Google-signed token from `companion-invoker@` only |
| `POST /internal/daily` | Cloud Scheduler `companion-daily`: renew Gmail watches, catch-up sync |

## Run locally

```sh
npm install
npm test                      # unit tests, no network
npm run typecheck
# Real Bedrock, sample data in memory, auth bypassed:
eval "$(aws configure export-credentials --format env)"; export AWS_REGION=us-east-1
npx tsx scripts/dev-server.ts
npx tsx scripts/voice-client.ts some-speech.wav   # acts like the phone
```

## One-off tasks (server-side)

`scripts/ops.sh <task>` runs a task in the Cloud Run job `companion-ops`, with the same AWS role and Gmail access as the API,
and prints its log. Needs only your Google login.

| Task | What it does |
|---|---|
| `inbox-dry-run` | Sorts the last 7 days of both inboxes in memory and prints what would show and notify. Saves nothing |
| `sync` | Reads new mail in both inboxes and OPay into Firestore (same as `POST /v1/sync`) |

After changing code, update the job's image too: `gcloud run jobs update companion-ops --image <same image as the service>`.

## Environment (Cloud Run)

| Variable | Value |
|---|---|
| `OWNER_UID` | Your Firebase Auth UID. Required on Cloud Run |
| `AWS_ROLE_ARN` | AWS IAM role assumed through federation |
| `AWS_FEDERATION_AUDIENCE` | Audience in the Google ID token, must match the role's trust policy (default `companion-aws`) |
| `AWS_REGION` | `us-east-1` |
| `CHAT_MODEL_ID` | default `zai.glm-4.7-flash` |
| `SONIC_MODEL_ID` | default `amazon.nova-2-sonic-v1:0` |
| `TIMEZONE` | default `Africa/Lagos` |
| `INVOKER_SA`, `PUBLIC_URL`, `GMAIL_PUSH_TOPIC` | Turn on the `/internal` routes (push and daily) |
| `GMAIL_OAUTH_CLIENT`, `GMAIL_TOKEN_PERSONAL`, `GMAIL_TOKEN_WORK` | From Secret Manager |
