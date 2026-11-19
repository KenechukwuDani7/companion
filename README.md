# LLM endpoint latency bench

One script (`bench.py`), one config (`config.yaml`), one report command. Compares response speed of
OpenAI-compatible endpoints (Amazon Bedrock `bedrock-runtime`, NVIDIA `integrate.api.nvidia.com`).

## Setup

```sh
uv venv --python 3.12 .venv            # or: python3.11+ -m venv .venv
uv pip install --python .venv/bin/python -r requirements.txt   # or: .venv/bin/pip install -r requirements.txt
cp .env.example .env                   # then fill in the four values
```

`.env` (never printed, never written to results):

| var | notes |
| --- | --- |
| `BEDROCK_API_KEY` | Amazon Bedrock API key, sent as `Authorization: Bearer <key>` |
| `BEDROCK_REGION` | e.g. `us-east-1`; used in the base URL and by `list-models` |
| `NVIDIA_API_KEY` | starts with `nvapi-` |
| `CONTEXT_DEV_API_KEY` | only for the `web` suite |

Fixtures: `fixtures/app_data.json` (fake goals/meals/weigh-ins/timetable, ~1.5k tokens; the real count is
recorded as `prompt_tokens`) and `fixtures/food.jpg` (vision suite).

## 1. Find model IDs, then fill `config.yaml`

```sh
.venv/bin/python bench.py list-models --filter nemotron
```

* NVIDIA: `GET https://integrate.api.nvidia.com/v1/models`.
* Bedrock: **`bedrock-runtime` does not implement `GET /models`** (AWS docs), so this prints
  `ListFoundationModels` and `ListInferenceProfiles` from the control plane
  (`bedrock.<region>.amazonaws.com`), plus `bedrock-mantle` `/v1/models` as a separate, labelled list.
  Some models must be called through an inference-profile ID (`us.…` / `global.…`) on bedrock-runtime.

Put the IDs in `model_id`. Targets with an empty `model_id` or missing key are skipped with a warning.
Set `settings.web_url` for the web suite. Delete targets that don't exist (e.g. Nano 2 VL on NVIDIA).

## 2. Run

```sh
.venv/bin/python bench.py --suite chat --runs 1                      # smoke test
.venv/bin/python bench.py --suite chat,tools,advice,vision,web --runs 5
```

Flags: `--targets a,b` (names or providers), `--no-think`, `--max-tokens`, `--max-retries 3`,
`--timeout 120`, `--pause-min 0.5 --pause-max 2.0`.

* One warm-up chat request per target first. It is written to the JSONL with `warmup: true` and excluded from reports.
* Requests are interleaved (A, B, A, B …) with a random pause between calls.
* Rolling 60 s throttle per provider, strictly below the limit (NVIDIA ≤ 39/min, Bedrock ≤ 99/min). Retries count.
* Every retry is logged to stderr and stored in `attempts`. Retries are only attempted before output starts
  (429, 5xx, connection errors, timeouts; honours `Retry-After`). A failure mid-stream is recorded, not retried.
* `--no-think` merges each target's `thinking_off_extra_body` (empty by default; add what your provider documents).

## 3. Report

```sh
.venv/bin/python bench.py report              # newest results/*.jsonl
.venv/bin/python bench.py report --all        # all files
```

Median and p90 of TTFT, total time and tokens/s per target per suite, plus error / 429 / retry counts.

## Metric definitions

* `ttft_s`: first streamed output of any kind (reasoning, text or tool-call chunk), measured from just before
  the request is sent (includes connect/TLS). `ttfc_s`: first *visible* output (excludes reasoning). `ttft_tool_s`: first tool-call chunk.
* `total_s`: request start → stream end for the successful attempt (throttle sleeps excluded).
* `tps`: `(output_tokens − 1) / (last output chunk − first output chunk)`. `output_tokens` is from `usage`
  (requested with `stream_options.include_usage`); if the endpoint sends none, it is the chunk count and `tokens_estimated: true`.
* `reasoning_seen`: `reasoning_content`/`reasoning` deltas, `<think>` in content, or `reasoning_tokens` in usage.
* `web` suite: `total_s` = both LLM calls + scrape; `scrape_s` is time inside `client.web.scrape`; `ttft_s` is turn 1.
* Each record has UTC + local timestamp, local timezone, and coarse public location (country/region/city/org from
  `ipinfo.io`; the IP itself is not stored).
