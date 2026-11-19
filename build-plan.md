# Personal productivity app: build plan and decisions

Personal app, for one user, on one phone. Design canvas (14 screens): https://claude.ai/artifact/SaqGR76T4xBqd92XzgD4uy

Items marked **(proposed)** were suggested and not objected to, so confirm them. Everything else was stated directly or decided after testing. Last updated 2026-11-18.

---

## 1. Decisions made

### Scope and platform
- Personal use only. The live link is open only to you. Security is light, but Firestore rules allow only your user ID, and no secrets live in the app.
- Flutter app with Firebase (Firestore, Auth, Storage).
- **Backend: Cloud Run, in the companion's own Firebase project.** It is fully separate from the production project (`bent4l`). Nothing is shared except the billing account.
- API keys and AWS access live only on the backend.
- Screens never show backend detail (model names, providers, rate limits). Front end shows abilities only.

### Goals, routine and check-ins
- Goals can be added in the app: hours a week, times a week, or a daily task.
- The DevCareer channel curriculum already exists. Its timetable is imported and turned into daily goals.
- End-of-day check-in at **9pm** (notification): mark what was achieved, then plan tomorrow's tasks.
- Sunday end-of-day includes the weekly weigh-in **(proposed)**.

### Body and food
- **Profile:** height, date of birth (not age, so it stays correct), sex, activity level. One record, used by the calorie target and BMI.
- Steps: the phone's **built-in step sensor** (no Google Fit, no Health Connect).
- Weight: weekly weigh-in with a target.
- **Target is set by pace or by date, not both.** The app works out the other one.
- **BMI** = weight in kg ÷ (height in m)². Calculated each time, never stored. Shown on Weight and Weekly weigh-in, including the BMI at the target weight. Warn if the target is below BMI 18.5. BMI is not used in the calorie maths.
- Daily calorie target uses Mifflin-St Jeor (weight, height, age, sex), times an activity factor, minus the daily deficit for the pace. It uses the **latest weigh-in** (decided 2026-11-19: the owner said averaging the last 3 changes nothing in practice). Safety floor 1,500 kcal **(proposed)**. Step calories are not added on top of the activity factor.
- **Meals: the vision model names the items and estimates grams. Plain code works out calories from a food table.** Model calorie guesses varied up to 2x for the same plate, so they are not used directly. Every estimate is editable.
- Screen time via Android usage access **(proposed)**.

### Finances (OPay)
- Track daily spending (what it was for) and daily income (where it came from), OPay only.
- **Source: OPay's transaction emails**, read from Gmail (read-only, `ikennaexcel21@gmail.com`). Sender `no-reply@opay-nigeria.com`, subjects "Transfer Successful" and "Payment Successful". Parsed in code: amount, recipient or merchant, reference (dedupe key), date and time, balance after. All 373 emails since May 2026 parse, with no duplicates.
- **OPay does not email money received, USSD payments, or airtime and data.** These show as **balance changes**: the jump in balance between two emails, with the time window. USSD use can make windows several days wide, and one change can mix money in and out (it is the net).
- Balance changes count in the daily totals as untagged until explained. The user explains one with a single label or splits it into parts ("27k from the client, 2k airtime by USSD"); parts must add up to the change, and up to ₦50 left over is filed as interest or fees. Changes under ₦20 in are filed as OPay interest automatically. A late email that fills a gap updates or removes untagged changes; explained ones are never touched.
- Money received only becomes visible at the next OPay email, because that is when the new balance is known.
- **First sync done 2026-11-18**: 18 emails (17 in November plus the last October one as the starting balance), 16 balance changes, nothing duplicated on re-run. November to the 17th: spent ₦78,209.14, received ₦109,438.34; 15 items to tag or explain.
- OPay transactions save automatically. Categories are guessed from the name; the user's tags are remembered per name. Tagging or logging through the assistant uses Apply cards. Spending categories: food, transport, data/airtime, bills, shopping, family, transfer to person, other. Income: salary, client/business, transfer from person, refund, other.
- Gmail link: Desktop OAuth client, app published unverified ("In production"), refresh token in Secret Manager (`gmail-oauth-client`, `gmail-refresh-token`), mounted on Cloud Run. Re-link with `backend/scripts/link-gmail.ts`. Gmail's per-minute quota needs backoff on big syncs.
- Homepage and privacy policy for the consent screen: https://ichaka-companion.web.app (Firebase Hosting, `hosting/`).

### Inbox and content
- Bent join-request reports arrive by **email**, read through the Gmail API (read-only).
- Work and personal inboxes, with Bent reports and hiring replies surfaced.
- **Two inboxes, both linked (read-only):** personal `ikennaexcel21@gmail.com` (OPay emails) and work `ichaka@bent.com.ng` (Google Workspace). Secrets `gmail-token-personal`, `gmail-token-work`, shared `gmail-oauth-client`; both mounted on Cloud Run (revision 00010). Re-link one with `link-gmail.ts <client json> <personal|work> <email>`.
- **Bent join-request reports** (work inbox): sent by Bent's system as "Ichaka from Bent" to `ichaka@bent.com.ng`, subject "New join request waiting (score N/100)", about 8 a week (104 in 90 days). Body: score, recommendation (e.g. decline), flag codes (e.g. hostile_intent, low_effort), and a "Review join requests" link to the admin portal. No applicant name.
- **Hiring replies come only from the personal inbox**: replies about jobs the owner applied to. No clear examples in the last 120 days; the personal inbox is mostly LinkedIn job alerts, "Jobber" digests from ichaka.com.ng and job-board newsletters. One "Did you hear back from Askable?" nudge from Himalayas.
- **Jobber** (personal inbox, `jobber@ichaka.com.ng`, the owner's job-matching service; ~3.7 emails a day, 221 in 60 days). Important. Email types:
  - Daily status "Jobber · N problems · $X today" (29): problems list (people short of their 20-job target, sources with zero yield, model failures, stalled ticks) and a per-person delivery table (sent, time, applied).
  - Owner's own job digest "N jobs + M opportunities to apply for" (28, daily ~07:38 Lagos): role, company, location, match %, closing date.
  - Alerts: "processing error" (80), "daily AI credit warning" (35), "VM progress is stale" (26), "email overdue" (9), "dispatch failed" (1), "VM tick is stale" (1).
- **Bent applications** (work inbox): people applying to join Bent, as replies to "Your Bent application" (2 in 180 days).
- **Startup programs** (work inbox): Bent's own applications to programs, credits and investors. Seen: AWS Activate (`startups.aws`), NVIDIA Inception (credit requests for AWS, Google Cloud, Lightning AI), Google for Startups Cloud Program ("Action Required"), Google Developer Program / GEAR, Ramp, Clowdey ("AWS Credits for Bent"), Boardy (intros).
- Work-inbox noise to handle: Google Cloud latency alerts ("[ALERT]/[RESOLVED] p# request latency above # second", 218 in 30 days) and SES delivery failures (7 in 30 days).
- **How often email is checked (live since 2026-11-19, revision 00014):**
  - **Gmail push** for both inboxes: Gmail → Pub/Sub topic `gmail-push` → push subscription `gmail-push-to-api` → `POST /internal/gmail-push`. Each notification first asks Gmail's history whether a message arrived; reads and archives end there. New mail syncs that inbox (and OPay, only if an OPay email arrived).
  - **Daily job** `companion-daily` (Cloud Scheduler, us-east4, 05:30 Lagos): renews both watches (Gmail stops after 7 days) and runs a catch-up sync. First run: 7.6 s; watches valid to 2026-11-26.
  - **App open**: `POST /v1/sync`.
  - Push and Scheduler call with Google-signed tokens from `companion-invoker@` (no IAM roles); the backend checks the token's URL and account. Pushes are always acknowledged so failures can't loop; the daily job catches anything missed.
  - Scheduler slots: the billing account had one paused job (`bent4l` `firebase-schedule-recoverTrustScores-europe-west1`), deleted 2026-11-19, backup in `infra/backups/`. Redeploying that Firebase function would recreate it.
- Built earlier: `POST /v1/sync` (both inboxes + OPay).
- **Decisions (2026-11-18):**
  - Jobber: only the **AI spend** is shown (no problems list, no alerts, no notifications). It never goes into Finances (covered by credits; all real money is in naira).
  - Job digest: one Today tab, "N jobs to apply for", which opens the owner's Jobber page. No per-job list.
  - Bent (join requests, applications, production alerts): shown in the app, **never notifies**.
  - Notifies: hiring replies (personal) and startup-program emails that give a decision, ask for action, or are a person replying (work).
  - Bulk mail (unsubscribe header) never notifies and is never sent to the model. Up to 40 model calls per sync.
- Jobber's "$X today" is not cumulative: 18 Nov showed $2.10 (09:02), $4.71 (20:32), $2.96 (21:02). The app shows the latest; meaning to be confirmed with the owner.
- Dry run on the last 7 days (nothing saved): personal 148 emails, work 277; would notify 11 (all startup programs: Google for Startups "Action Required", AWS Activate approved, NVIDIA Inception welcome, replies from Ramp, Clowdey, Boardy); 68 join requests, 2 Bent applications; no hiring replies found.
- Content calendar for X drafts, with a button that opens X with the text filled in.

### Assistant ("Jarvis")
- A real assistant with access to all app data. It takes instructions to change things in the app, or gives advice from your data.
- **Voice is live speech-to-speech**: it talks back, can be interrupted, and replies start in about 1 second. Text and photos work in the same conversation.
- **Push-to-talk first.** A wake word ("Hey Jarvis") is later; it needs a background service and costs battery.
- **Floating assistant bubble (decided 2026-11-19):** a draggable bubble on every page (not on Sign-in) and **over other apps** (Android "display over other apps" + a microphone foreground service). Tapping it opens the assistant panel: speak (Sonic) or type (GLM 4.7 Flash), with Apply cards inline. The assistant is told which page is open, so "the 3k one" or "make it 7 hours" refers to what's on screen. Conversation history is a sub page of the panel.
- **The Ask tab is dropped.** Bottom bar: Today, Move, Meals, Inbox, Goals.
- **The assistant is called Ichaka**, male voice (Nova 2 Sonic `matthew`, en-US). Set in `ASSISTANT_NAME` (backend prompt) and shown on the bubble and panel. Live from revision 00016.
- Voice and typed chat use **the same tools**.
- **Every change needs approval.** Write tools only propose a change; the app shows Apply / Edit / Dismiss. The assistant must never say a change is done unless a tool returned "proposed". (Tested: without tools, the voice model claimed changes it had not made.)
- Photos sent to the assistant go through the vision model first. The description is passed into the conversation as text.
- Voice audio is sent to AWS. Accepted for a personal app.
- Web access through **Context.dev**.

---

## 2. AI setup (tested 2026-11-17 and 18)

| Role | Model | Provider | Est. cost a month | Status |
|---|---|---|---|---|
| Voice | Nova 2 Sonic (`amazon.nova-2-sonic-v1:0`) | AWS Bedrock, **us-east-1** | ~$3 | Access works. First audio in 0.94–1.21 s over 8 test turns. Heard "eba" and "egusi" correctly in a synthetic voice. **Your own voice not tested yet** |
| Typed chat and tools | GLM 4.7 Flash (`zai.glm-4.7-flash`) | AWS Bedrock, us-east-1 | ~$0.15 | **Confirmed.** 76/80 on 8 tasks x 10 runs through the real backend, median 2.3 s, about $0.26 per 1,000 turns. Weight and shorthand questions 40/40 after adding `get_weight_progress` and the abbreviation rules. GLM 4.7 (15/15, $1.75 per 1,000) is the upgrade if Flash disappoints |
| Meal photos | Gemma 4 31B | NVIDIA free tier | $0 | 10/10 on 5 meal photos. 4–80 s, varies with load |
| Photo fallback | Llama 4 Maverick | AWS Bedrock, us-east-1 | cents | 7/10, 1.7–4 s. Needs the Converse API |

The agent and voice models are different from the food model.

### Findings that shaped the choice
- **Vision, 5 photos x 2 runs:** Gemma 4 10/10, Kimi K3.1 Pro 8/10, Llama 4 Maverick 7/10, Qwen3 VL 6/10, Nemotron 3.5 Super VL 6/10 (it called egusi "vegetable stew" every time). Nemotron Nano 2 VL (Bedrock) failed the egusi plate in all 3 runs. Mistral and Nova models got Nigerian dishes wrong.
- **Typed chat, 8 Bedrock models, 5 tool tasks each:** Qwen3 32B and Ministral 14B said you were losing weight faster than the target when you were behind. Nemotron Nano asked for data instead of reading it. Nemotron Super returned an empty answer. gpt-oss 20B and 120B were correct but slower (4–10 s) and put `<reasoning>` text in the reply.
- **NVIDIA free tier is slow and unpredictable** (same model, 4.5 s one day, 17–80 s the next). Fine for meal photos, not for the assistant.
- **Sonic does not accept the Bedrock API key** for its live connection (403). It needs AWS IAM credentials.
- **Photo pipeline:** NVIDIA Gemma 4 first. If it errors or takes over 45 s, fall back to Llama 4 Maverick on Bedrock (about $0.0004 a photo) **(proposed)**.

### Assistant tools (draft)
- **Read:** `get_goals`, `get_today`, `get_meals(date)`, `get_weighins`, `get_timetable`, `get_profile`, `get_inbox_summary`
- **Write (needs approval):** `add_goal`, `update_goal`, `add_task`, `move_block`, `log_meal`, `set_target`, `save_draft`
- **Web:** `scrape_page(url)`, plus search if Context.dev supports it

### Test harness
- `bench.py` + `config.yaml`: latency suites (chat, tools, advice, vision, web).
- `vision_multi.py`: every photo in `fixtures/` through the shortlisted vision models.
- `agent_bench.py`: full tool loops on Bedrock models, scored per task.
- Results in `results/`. Keys in `.env`, never printed.

---

## 3. Backend and infrastructure

| Piece | Choice |
|---|---|
| Project | **`ichaka-companion`** (display name "Companion"), its own Google Cloud project, Blaze plan, billing account shared with `bent4l`. gcloud configuration `companion`; the default configuration stays on `bent4l` |
| Server | Cloud Run, **us-east4 (Northern Virginia)**, scale to zero, startup CPU boost |
| Database | Firestore, us-east4 next to Cloud Run (location can't be changed later) |
| Auth | Firebase Auth, Google sign-in |
| Photos | Firebase Storage, resized to about 1024 px on the phone before upload |
| AWS access | **Workload identity federation**: an AWS IAM role trusts the Cloud Run service account. No AWS keys stored. Role allows only Sonic and the chosen Bedrock models, in us-east-1 |
| AWS region | **us-east-1 for everything** (Sonic, GLM 4.7 Flash, Llama 4 Maverick). It has the largest model catalog, and all our tests ran there |
| Service account | Dedicated one for Cloud Run, not the default compute account |
| Secrets | Secret Manager (NVIDIA key, Context.dev key, Gmail tokens) |
| Budget | Google: $10 a month on `ichaka-companion`. AWS: "Companion app (GLM 4.7 Flash + Nova Sonic)", $10 a month, counts only the six us-east-1 usage types for GLM 4.7 Flash and Nova 2 Sonic tokens, before credits. Alerts at 50%, 100% and forecast 100% to ikennaexcel21@gmail.com. Add the Llama 4 Maverick usage types if the photo fallback is built |

### Setup done (2026-11-18)
- Project created and linked to billing. "My First Project" (`project-09e1e8e4-cbb1-4deb-960`) was unlinked to make room: the account allows 5 linked projects, and that one only had default APIs enabled.
- APIs enabled: Firestore, Cloud Run, Secret Manager, Artifact Registry, Cloud Build, IAM, IAM Credentials, Identity Toolkit, Firebase Storage, Cloud Storage, Billing Budgets.
- Firestore `(default)` database, Native mode, us-east4.
- Firestore rules deployed: the phone has no access until the owner UID is filled in (`firestore.rules`).
- Service account `companion-api@ichaka-companion.iam.gserviceaccount.com` with `roles/datastore.user`.
- Artifact Registry repo `companion` (Docker, us-east4). Cleanup keeps the 3 newest images and deletes anything older than 7 days.
- Budget "Companion (ichaka-companion)": $10 a month, alerts at 50%, 90%, 100% and forecast 100%.
- **AWS role** `arn:aws:iam::251528148131:role/companion-bedrock`. It trusts only Google ID tokens for `companion-api` (sub and azp = `102198149681109812348`, aud = `companion-aws`), and allows only `zai.glm-4.7-flash` (InvokeModel) and `amazon.nova-2-sonic-v1:0` (bidirectional stream) in us-east-1. Add Llama 4 Maverick when photo fallback is built.
- **Cloud Run** `companion-api`: https://companion-api-580966969970.us-east4.run.app. 1 vCPU, 512 MiB, 0–2 instances, concurrency 20, 60-minute request timeout (voice), startup CPU boost, public at the network level, with Firebase token + owner check in the app. Federation confirmed: the startup log shows `assumed-role/companion-bedrock/companion-cloud-run`.
- Images built with Cloud Build into the `companion` repo, then deployed by tag.
- **Cloud Run job `companion-ops`** (same image, service account, AWS role and Gmail secrets as the API) runs one-off tasks server-side, so this laptop needs no AWS login: `backend/scripts/ops.sh inbox-dry-run | sync`. First real inbox sync ran through it on 2026-11-18: personal 149 emails (1 to notify: OpenAI "Codex Ambassador application" rejected), work 279 (11 to notify, all startup programs); 49 model calls, none failed.
- Health check is `GET /health`. Cloud Run reserves paths ending in "z", so `/healthz` never reaches the container.
- Google sign-in enabled; one user (the owner). `OWNER_UID` set on Cloud Run (revision 00003) and Firestore rules deployed allowing only that UID. Firebase web app "Companion dev sign-in" registered for local testing (`backend/scripts/signin-helper.ts`).
- **Live test passed (revision 00005):** chat read 1.8–2.8 s, chat write with Apply card 1.1–1.9 s, voice ready in 0.9 s and first spoken reply 2.4 s after speech, with the meal Apply card. Test cards were dismissed.
- Fixes found by the live test: token check no longer asks Firebase for revocation (the service account had no permission for it, so every token was rejected); Sonic needs `bedrock:InvokeModel` as well as the bidirectional-stream action. IAM policy files are in `infra/aws/`.
- **Reply checks (revision 00007):** if Apply cards exist but the reply says the change is done, the model is asked once to reword; if it still claims it, the reply is replaced with the card text. If the reply mentions Apply but no card exists and a correction fails, the user is told nothing was set up. No-op changes (same hours, same start time) are rejected. Replies always in English. Voice no longer reads meals before logging one.
- Still to do: Storage bucket at the Meals step.

### What the server does
- The assistant tool loop for typed chat (Bedrock).
- **Voice relay:** the phone opens a WebSocket to Cloud Run, and Cloud Run holds the live Sonic connection. Sonic connections last up to 8 minutes, so the server reconnects and carries the conversation over (AWS sample pattern). Cloud Run allows WebSocket requests up to 60 minutes.
- Meal photo analysis (vision model, then food table).
- Gmail reading and Bent report parsing.
- Context.dev web calls.

### Regions (decided 2026-11-18)
- **Everything in US East:** Cloud Run and Firestore in us-east4, AWS in us-east-1. One user, so the extra distance doesn't matter.
- Measured from Lagos, one TCP round trip: AWS us-east-1 355 ms, AWS EU regions 242–270 ms. That's about 100 ms more per round trip, which is acceptable here.
- EU was considered and dropped. Within the EU, Sonic is only in Stockholm, and Llama 4 Maverick isn't offered at all.
- The Bedrock API key in `.env` is for us-east-1, so local tests keep working. The server uses federation, not the key.

### Cold starts
- Scale to zero means the first request after a quiet spell waits for the container to start, likely a few seconds for a Python server.
- The app wakes the server when you open it or the assistant screen, so it is usually ready before you speak.
- Measure the real cold start after the first deploy. If it is still annoying, set minimum instances to 1 (about +$10 a month).

### Estimated monthly cost
| Item | Estimate |
|---|---|
| Sonic voice (10 min a day) | ~$3.00 |
| Typed chat | under $1.00 |
| Meal photos | $0 |
| Cloud Run (scale to zero) | ~$0.45 |
| Network (voice audio) | ~$0.15 |
| Firestore, Auth, Storage, Logging, Secrets | $0 (free tiers) |
| Artifact Registry | $0–0.10 (set a cleanup policy) |
| **Total** | **~$4–5** (Context.dev not priced yet) |

Rates: Sonic about $0.003 per minute of open mic (silence is billed) and $0.017 per minute of Sonic speaking. Push-to-talk keeps the mic closed when not in use.

---

## 4. Technical notes
- **Steps:** the sensor gives a count since the last restart. Read it in a periodic background task (WorkManager, every 15 minutes at the shortest) and whenever the app opens, then split the differences by day. Handle the reset after a reboot. Needs the Android "Physical activity" permission. Check the phone has a step-counter sensor.
- **9pm notification:** some phone makers (Samsung, Xiaomi, Tecno, Infinix) kill scheduled notifications through battery saving. Ask to exempt the app.
- **Gmail:** while the Google OAuth app is in "Testing" mode, refresh tokens expire after 7 days. If the work inbox is Google Workspace, the admin may block the app. Signing in to the app and linking inboxes are separate grants.
- **Firestore rules:** allow only your user ID. Test-mode rules are open to anyone and expire after 30 days.
- **Prompts:** data the assistant reads is sent to AWS (Bedrock) and photos to the vision provider. Accepted for a personal app.

---

## 5. Build order

0. **Backend first test (riskiest parts first):** Firebase project, Cloud Run service, AWS federation, one Sonic voice session through the WebSocket relay with one read tool and one write tool, an Apply card, and one Gmail read.
1. **Setup:** Flutter project, data model including the profile, Google sign-in, Firestore rules.
2. **Goals core:** goals, budgets, timers, Today screen, local notifications (including 9pm).
3. **Daily loop:** end-of-day check-in, DevCareer timetable import.
4. **Body:** step sensor, screen time, weekly weigh-in, weight trend, BMI, calorie target.
5. **Meals:** text logging and the food table first, then photo logging.
6. **Assistant:** typed chat on the shared tools, approval flow, then voice.
7. **Inbox:** Gmail API, Bent report parsing, priority tagging.
8. **Content and web:** content calendar, Context.dev tools.
9. **Tune:** speed, prompts, edge cases.

---

### Progress (2026-11-19)
- **Step 0 done**, and the server side of steps 6 (assistant), 7 (inbox) and Finances.
- **Flutter app started** in `app/` (Flutter 3.44.2, package `ng.com.ichaka.companion`, minSdk 26). Debug APK builds.
  - Built: Google sign-in, five-tab shell (black pill), Ichaka bubble on every page (drag, throw, spring to edge), assistant panel (type or talk, Apply cards, page context), Today (money card, Jobs to apply for, Jobber AI spend, startup programs, needs-you list), Money (today/week/month, by category and source, to tag), Inbox (filters, swipe to mark done).
  - Placeholders: Move, Meals, Goals.
  - Not yet: bubble over other apps, End of day, Weight, Calorie target, explain-balance UI.
  - UI direction: artifact "Companion UI direction" (reference: Track Time / Focus Session / Your Progress), built with the emil-design-eng and mobile-native skills.
  - Build notes: `permission_handler` dropped (needs SDK 37); plugins forced to compileSdk 36 in `android/build.gradle.kts`.
- Backend revision 00017: the assistant is told which page is open (`context` in `/v1/chat` and the voice start message).

### Status (2026-11-19, backend revision 00034)
- **Models:** typed chat, voice thinking and inbox sorting all use **Kimi K3.1** (`us.moonshotai.kimi-k3.1`, ~$4.40/$22 per M tokens; 28/28 on the hard benchmark). Sonic still listens and speaks and hands questions to Kimi through a `think` tool. Strict rule: only state facts from tools, attachments or the user; otherwise say it can't be verified. AWS budget raised to $40 and counts Kimi.
- **Meal photos:** Gemma 4 31B (NVIDIA) names items and estimates grams; calories = grams × kcal per 100 g from the **FAO/INFOODS West Africa table (2019)** (`backend/src/meals/foodTable.json`, 563 foods). Items not in the table (most soups, stews, swallows) keep the model's estimate and are labelled "estimate". Fallback: Llama 4 Maverick on Bedrock if Gemma fails or takes over 45 s. Saved foods and macros dropped (calories only).
- **App pages built:** Today (money, Jobber, tasks, DevCareer today, End of day and Content links, bubble-over-apps switch), Money (tap to tag or explain/split a balance change, left out of totals), Move (steps, weight trend, weigh-in, target by pace or date, BMI at target with underweight warning, calorie target, screen time), Meals (snap meal, type it, by day), Inbox, Goals (timers, sessions, daily ticks, DevCareer timetable), End of day, Content calendar (X drafts, open X with draft, ideas), Jobber (matched jobs, cold email page).
- **Assistant:** attachments (photos, PDFs), PDFs attached to emails (e.g. OPay statements), record corrections (edit/delete/exclude/undo), tasks, X drafts, timetable, steps, Jobber, web search and page reading (**Exa**, needs `EXA_API_KEY`). Replies are formatted; conversation history is kept on the phone.
- **Notifications:** 9pm End of day, Sunday 08:00 weigh-in, DevCareer 30 minutes before (all scheduled on the phone); email that should notify is pushed by the server (FCM). HyperOS: set Companion's battery to "No restrictions".
- **Bubble over other apps:** foreground service + "Display over other apps"; tap opens Ichaka listening.
- **Jobber:** read-only feed on the Jobber Worker (`GET /companion/v1`, token `COMPANION_TOKEN` in the Worker, `jobber-token` in Secret Manager). Only the owner's account (`ikenna`): matched jobs and the cold email page (`outreach_contacts`). AI spend is all of Jobber, cumulative for the UTC day; the app shows the live figure. The VM itself has no inbound API (it's an Instabox machine reached only via the CLI), so the Worker's D1 database is the source.
- **DevCareer:** Q4 2026 curriculum imported (36 items, 09:00 default). Re-import from Goals → DevCareer timetable.
- **Landscape:** not supported (mobile portrait only).

## 6. Open items
1. **Your voice:** record 5–10 commands on your phone, with Nigerian food names, to check Sonic understands your accent.
2. **Food table gap:** the FAO table has no egusi, ogbono, efo, okra soup, eba, amala, pounded yam, jollof, moi moi, akara or suya; those stay estimates. Add values from a Nigerian source if one is found.
3. **Exa key:** add `EXA_API_KEY` to Secret Manager and Cloud Run to turn on web search.
4. **AWS root account:** the CLI is signed in as root. Use a limited IAM role or user for anything long-lived.
5. **Jobber repo:** the `/companion/v1` feed is deployed but not committed in the Jobber repo (`web/src/index.js`).
