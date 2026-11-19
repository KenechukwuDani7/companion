#!/usr/bin/env python3
"""Latency benchmark for OpenAI-compatible chat endpoints.

    python bench.py list-models [--filter nemotron]
    python bench.py --suite chat,tools,advice,vision,web --runs 5
    python bench.py report [--file results/2026-11-17.jsonl | --all]

See README.md. Secrets come from .env and are never printed or written to results.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import platform
import random
import re
import sys
import time
import uuid
from collections import defaultdict, deque
from pathlib import Path
from types import SimpleNamespace

import httpx
import openai
import yaml
from dotenv import load_dotenv
from openai import OpenAI

ROOT = Path(__file__).resolve().parent
SUITES = ["chat", "tools", "advice", "vision", "web"]
SUITE_REQUIRES = {"chat": None, "advice": None, "tools": "supports_tools",
                  "vision": "supports_vision", "web": "supports_tools"}
SECRET_ENVS = {"BEDROCK_API_KEY", "NVIDIA_API_KEY", "CONTEXT_DEV_API_KEY"}


# --------------------------------------------------------------------------- logging / secrets

def redact(text) -> str:
    """Remove anything that looks like one of our secrets from a string."""
    s = str(text)
    for name in SECRET_ENVS:
        v = os.environ.get(name)
        if v and len(v) >= 6:
            s = s.replace(v, "***")
    s = re.sub(r"nvapi-[A-Za-z0-9_\-]+", "nvapi-***", s)
    s = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9_\-\.=+/]{8,}", r"\1***", s)
    return s


def log(msg: str) -> None:
    print(f"{dt.datetime.now().strftime('%H:%M:%S')} {redact(msg)}", file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- config

def expand_env(s: str) -> str:
    def sub(m):
        v = os.environ.get(m.group(1))
        if not v:
            raise SystemExit(f"config.yaml needs ${{{m.group(1)}}} but it is not set in the environment/.env")
        return v
    return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", sub, s)


def load_config(path: str) -> dict:
    cfg = yaml.safe_load(Path(path).read_text())
    cfg.setdefault("settings", {})
    cfg.setdefault("rate_limits_per_minute", {})
    for t in cfg["targets"]:
        t.setdefault("name", f"{t['provider']}/{t.get('model_id') or '?'}")
        SECRET_ENVS.add(t["api_key_env"])
    return cfg


def usable_targets(cfg: dict, only: list[str] | None, need_base_url: bool = True) -> list[dict]:
    """Targets with a model_id and an API key. Skips are logged, never silent."""
    out = []
    for t in cfg["targets"]:
        if only and t["name"] not in only and t["provider"] not in only:
            continue
        if not t.get("model_id"):
            log(f"[skip] {t['name']}: model_id is empty in config.yaml")
            continue
        if not os.environ.get(t["api_key_env"]):
            log(f"[skip] {t['name']}: {t['api_key_env']} is not set")
            continue
        if t["provider"] == "nvidia" and not os.environ[t["api_key_env"]].startswith("nvapi-"):
            log(f"[warn] {t['name']}: {t['api_key_env']} does not start with 'nvapi-'")
        t = dict(t)
        t["base_url"] = expand_env(t["base_url"]) if need_base_url else t["base_url"]
        out.append(t)
    return out


# --------------------------------------------------------------------------- rate limit / retries

class RateLimiter:
    """Rolling 60 s window per provider; stays strictly below the configured rpm."""

    def __init__(self, limits: dict):
        self.limits = limits
        self.hist: dict[str, deque] = defaultdict(deque)

    def acquire(self, provider: str) -> float:
        rpm = self.limits.get(provider)
        if not rpm:
            return 0.0
        cap = max(1, int(rpm) - 1)
        waited = 0.0
        while True:
            now = time.monotonic()
            q = self.hist[provider]
            while q and now - q[0] >= 60:
                q.popleft()
            if len(q) < cap:
                q.append(now)
                return waited
            sleep = 60 - (now - q[0]) + 0.05
            log(f"[throttle] {provider}: {len(q)} requests in last 60s (cap {cap}); sleeping {sleep:.1f}s")
            time.sleep(sleep)
            waited += sleep


def classify(e: Exception) -> dict:
    """status code, retryability, Retry-After and a redacted message for any SDK/httpx exception."""
    status = getattr(e, "status_code", None)
    name = type(e).__name__
    retryable = (status == 429 or (status is not None and status >= 500)
                 or (status is None and (isinstance(e, (httpx.TransportError, openai.APIConnectionError))
                                         or "Connection" in name or "Timeout" in name)))
    retry_after = None
    resp = getattr(e, "response", None)
    if resp is not None:
        try:
            retry_after = float(resp.headers.get("retry-after"))
        except (TypeError, ValueError):
            pass
    msg = f"{name}: {redact(e)}"[:400]
    return {"status": status, "retryable": retryable, "retry_after": retry_after, "message": msg}


def backoff_delay(attempt: int, retry_after: float | None) -> float:
    return min(retry_after, 60.0) if retry_after else min(2 ** attempt + random.random(), 30.0)


# --------------------------------------------------------------------------- one streamed chat call

def llm_call(ctx, tg: dict, messages: list, tools: list | None = None, tool_choice: str = "auto") -> dict:
    kwargs = dict(model=tg["model_id"], messages=messages, stream=True, max_tokens=ctx.max_tokens)
    if tools:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = tool_choice
    body = dict(tg.get("extra_body") or {})
    if ctx.no_think:
        off = tg.get("thinking_off_extra_body")
        if off:
            body.update(off)
        elif tg["name"] not in ctx.warned_nothink:
            ctx.warned_nothink.add(tg["name"])
            log(f"[warn] --no-think: {tg['name']} has no thinking_off_extra_body in config.yaml; thinking left as-is")
    if body:
        kwargs["extra_body"] = body

    c = {"attempts": [], "retries": 0, "n429": 0, "throttle_wait_s": 0.0, "wall_s": 0.0, "error": None,
         "http_status": None, "ttft_s": None, "ttfc_s": None, "ttft_tool_s": None, "total_s": None,
         "output_tokens": None, "tokens_estimated": False, "tps": None, "tps_e2e": None, "prompt_tokens": None,
         "reasoning_seen": False, "reasoning_tokens": None, "finish_reason": None,
         "content": "", "tool_calls": [], "stream_usage": False}
    attempt = 0
    while True:
        c["throttle_wait_s"] += ctx.limiter.acquire(tg["provider"])
        use_usage = tg.get("supports_stream_usage", True) and tg["name"] not in ctx.no_usage
        kw = dict(kwargs)
        if use_usage:
            kw["stream_options"] = {"include_usage": True}
        t0 = time.perf_counter()
        try:
            raw = ctx.clients[tg["name"]].chat.completions.with_raw_response.create(**kw)
            status = raw.status_code
            stream = raw.parse()
        except Exception as e:  # request never produced a stream -> safe to retry
            el = time.perf_counter() - t0
            c["wall_s"] += el
            info = classify(e)
            c["attempts"].append({"attempt": attempt + 1, "status": info["status"], "error": info["message"],
                                  "elapsed_s": round(el, 3)})
            if info["status"] == 429:
                c["n429"] += 1
            if info["status"] == 400 and use_usage and re.search(r"stream_options|include_usage", info["message"], re.I):
                ctx.no_usage.add(tg["name"])
                c["retries"] += 1
                log(f"[retry] {tg['name']}: endpoint rejected stream_options; retrying without usage (tokens will be estimated)")
                continue
            if info["retryable"] and attempt < ctx.max_retries:
                delay = backoff_delay(attempt, info["retry_after"])
                c["retries"] += 1
                c["wall_s"] += delay
                log(f"[retry] {tg['name']}: attempt {attempt + 1} failed ({info['message'][:160]}); "
                    f"sleeping {delay:.1f}s then retry {attempt + 1}/{ctx.max_retries}")
                time.sleep(delay)
                attempt += 1
                continue
            c["http_status"] = info["status"]
            c["error"] = info["message"]
            return c

        # ---- stream established (HTTP status known); consume it
        c["http_status"] = status
        first = first_visible = first_tool = last_out = None
        chunks = 0
        usage = None
        parts: list[str] = []
        tcs: dict[int, dict] = {}
        try:
            for chunk in stream:
                now = time.perf_counter()
                if getattr(chunk, "usage", None):
                    usage = chunk.usage
                if not chunk.choices:
                    continue
                ch = chunk.choices[0]
                d = ch.delta
                if ch.finish_reason:
                    c["finish_reason"] = ch.finish_reason
                reasoning = getattr(d, "reasoning_content", None) or getattr(d, "reasoning", None)
                text = d.content or ""
                if reasoning or "<think>" in text:
                    c["reasoning_seen"] = True
                if reasoning:
                    chunks += 1
                    first = first or now
                    last_out = now
                if text:
                    parts.append(text)
                    chunks += 1
                    first = first or now
                    first_visible = first_visible or now
                    last_out = now
                if d.tool_calls:
                    chunks += 1
                    first = first or now
                    first_visible = first_visible or now
                    first_tool = first_tool or now
                    last_out = now
                    for tc in d.tool_calls:
                        slot = tcs.setdefault(tc.index if tc.index is not None else 0,
                                              {"id": None, "name": "", "arguments": ""})
                        if tc.id:
                            slot["id"] = tc.id
                        if tc.function:
                            slot["name"] += tc.function.name or ""
                            slot["arguments"] += tc.function.arguments or ""
        except Exception as e:  # failed mid-stream: NOT retried (output already started)
            info = classify(e)
            c["error"] = f"mid-stream: {info['message']}"
            if info["status"] == 429:
                c["n429"] += 1
        end = time.perf_counter()
        c["wall_s"] += end - t0
        c["attempts"].append({"attempt": attempt + 1, "status": status, "error": c["error"],
                              "elapsed_s": round(end - t0, 3)})
        c["total_s"] = end - t0
        c["ttft_s"] = first - t0 if first else None
        c["ttfc_s"] = first_visible - t0 if first_visible else None
        c["ttft_tool_s"] = first_tool - t0 if first_tool else None
        c["content"] = "".join(parts)
        c["tool_calls"] = [tcs[i] for i in sorted(tcs)]
        if usage is not None:
            c["stream_usage"] = True
            c["output_tokens"] = getattr(usage, "completion_tokens", None)
            c["prompt_tokens"] = getattr(usage, "prompt_tokens", None)
            det = getattr(usage, "completion_tokens_details", None)
            rt = getattr(det, "reasoning_tokens", None) if det else None
            c["reasoning_tokens"] = rt
            if rt:
                c["reasoning_seen"] = True
        if c["output_tokens"] is None:
            c["output_tokens"] = chunks
            c["tokens_estimated"] = True  # chunk count, not real tokens
        if first and last_out and last_out > first and c["output_tokens"] > 1:
            c["tps"] = (c["output_tokens"] - 1) / (last_out - first)
        if c["output_tokens"] and c["total_s"]:
            c["tps_e2e"] = c["output_tokens"] / c["total_s"]
        return c


def call_fields(c: dict) -> dict:
    """Subset of a call result that goes into the JSONL record."""
    keys = ["http_status", "retries", "n429", "attempts", "throttle_wait_s", "ttft_s", "ttfc_s", "total_s", "wall_s",
            "output_tokens", "tokens_estimated", "tps", "tps_e2e", "prompt_tokens", "reasoning_seen", "reasoning_tokens",
            "finish_reason", "stream_usage", "error"]
    return {k: c[k] for k in keys}


# --------------------------------------------------------------------------- helpers for checks

def strip_think(s: str) -> str:
    s = re.sub(r"<think>.*?</think>", "", s, flags=re.S)
    return s.split("</think>")[-1].strip()


def extract_json(s: str):
    s = strip_think(s)
    s = re.sub(r"```(?:json)?", "", s)
    i, j = s.find("{"), s.rfind("}")
    if i < 0 or j <= i:
        raise ValueError("no JSON object found")
    return json.loads(s[i:j + 1])


TYPE_CHECK = {
    "string": lambda v: isinstance(v, str),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "boolean": lambda v: isinstance(v, bool),
}


def schema_problems(schema: dict, args) -> list[str]:
    if not isinstance(args, dict):
        return ["arguments are not a JSON object"]
    props = schema.get("properties", {})
    out = [f"missing required '{r}'" for r in schema.get("required", []) if r not in args]
    for k, v in args.items():
        if k not in props:
            out.append(f"unexpected '{k}'")
        elif not TYPE_CHECK.get(props[k].get("type"), lambda _: True)(v):
            out.append(f"'{k}' should be {props[k].get('type')}")
    return out


def tool(name: str, desc: str, props: dict, required: list) -> dict:
    return {"type": "function", "function": {"name": name, "description": desc,
            "parameters": {"type": "object", "properties": props, "required": required}}}


PLANNER_TOOLS = [
    tool("update_goal", "Update a goal's weekly time budget.",
         {"name": {"type": "string", "description": "Goal name"},
          "weekly_hours": {"type": "number", "description": "New weekly hours budget"}}, ["name", "weekly_hours"]),
    tool("add_task", "Add or move a task/time block in the timetable.",
         {"title": {"type": "string"}, "day": {"type": "string", "description": "Weekday name or ISO date"},
          "time": {"type": "string", "description": "Start time, 24h HH:MM"}}, ["title", "day"]),
    tool("get_meals", "Fetch logged meals for a date.",
         {"date": {"type": "string", "description": "ISO date YYYY-MM-DD"}}, ["date"]),
]
SCRAPE_TOOL = tool("scrape_page", "Fetch a web page and return its content as markdown.",
                   {"url": {"type": "string", "description": "Absolute URL to fetch"}}, ["url"])


def image_data_url(path: Path) -> str:
    mime = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
    return f"data:{mime};base64,{base64.b64encode(path.read_bytes()).decode()}"


# --------------------------------------------------------------------------- suites
# Each returns the suite-specific part of the record. Metric fields come from call_fields().

def suite_chat(ctx, tg):
    c = llm_call(ctx, tg, [{"role": "user", "content":
                            "In 2-3 sentences, explain why consistent sleep matters for fitness progress."}])
    text = strip_think(c["content"])
    n = len([s for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()])
    return {**call_fields(c), "sentences": n, "check_ok": c["error"] is None and 2 <= n <= 3,
            "content_preview": text[:300]}


def suite_tools(ctx, tg):
    c = llm_call(ctx, tg, [
        {"role": "system", "content": "You are the assistant inside a personal planning app. Use the tools to act on requests."},
        {"role": "user", "content": "Move my course block to 7pm and raise its weekly budget to 7 hours."}],
        tools=PLANNER_TOOLS)
    schemas = {t["function"]["name"]: t["function"]["parameters"] for t in PLANNER_TOOLS}
    calls, all_json, all_schema, expected = [], True, True, False
    for tc in c["tool_calls"]:
        entry = {"name": tc["name"], "arguments": tc["arguments"][:500]}
        try:
            args = json.loads(tc["arguments"] or "{}")
            entry["json_valid"] = True
            probs = (["unknown tool"] if tc["name"] not in schemas else schema_problems(schemas[tc["name"]], args))
            entry["schema_problems"] = probs
            if tc["name"] == "update_goal" and not probs and args.get("weekly_hours") == 7:
                expected = True
        except json.JSONDecodeError:
            entry.update(json_valid=False, schema_problems=["invalid JSON"])
        all_json &= entry["json_valid"]
        all_schema &= not entry["schema_problems"]
        calls.append(entry)
    has = bool(calls)
    return {**call_fields(c), "ttft_tool_s": c["ttft_tool_s"], "tool_calls": calls, "n_tool_calls": len(calls),
            "args_json_valid": has and all_json, "args_schema_ok": has and all_schema, "expected_call": expected,
            "check_ok": c["error"] is None and has and all_json and all_schema,
            "content_preview": strip_think(c["content"])[:200]}


def suite_advice(ctx, tg):
    data = json.loads(ctx.app_data.read_text())
    c = llm_call(ctx, tg, [
        {"role": "system", "content": "You are a nutrition and fitness coach inside a habit-tracking app. "
                                      "Base your answer on the user's data only."},
        {"role": "user", "content": "My app data:\n" + json.dumps(data, separators=(",", ":")) +
                                    "\n\nAm I eating enough for my target?"}])
    text = strip_think(c["content"])
    return {**call_fields(c), "check_ok": c["error"] is None and len(text) > 50, "content_preview": text[:300]}


def suite_vision(ctx, tg):
    prompt = ('Identify the food in this image. Reply with ONLY JSON of this shape: '
              '{"items":[{"name":str,"estimated_portion":str,"estimated_kcal":number}],"total_kcal":number}')
    c = llm_call(ctx, tg, [{"role": "user", "content": [
        {"type": "text", "text": prompt},
        {"type": "image_url", "image_url": {"url": ctx.image_url}}]}])
    json_valid, n_items = False, 0
    try:
        j = extract_json(c["content"])
        items = j.get("items")
        n_items = len(items) if isinstance(items, list) else 0
        json_valid = n_items > 0 and all(isinstance(i, dict) and TYPE_CHECK["number"](i.get("estimated_kcal")) for i in items)
    except (ValueError, json.JSONDecodeError):
        pass
    return {**call_fields(c), "json_valid": json_valid, "n_items": n_items,
            "check_ok": c["error"] is None and json_valid, "content_preview": strip_think(c["content"])[:300]}


def scrape_with_retries(ctx, url: str):
    """Context.dev scrape; SDK retries disabled so every retry is ours and logged."""
    from context.dev import ContextDev  # imported lazily: only the web suite needs it
    if ctx.scraper is None:
        ctx.scraper = ContextDev(api_key=os.environ["CONTEXT_DEV_API_KEY"], max_retries=0, timeout=60.0)
    attempts, wall, attempt = [], 0.0, 0
    while True:
        t0 = time.perf_counter()
        try:
            page = ctx.scraper.web.scrape(url=url, formats={"markdown": True})
            el = time.perf_counter() - t0
            wall += el
            attempts.append({"attempt": attempt + 1, "status": 200, "elapsed_s": round(el, 3)})
            mdo = getattr(page, "markdown", None)
            md = getattr(mdo, "data", None)
            if not md:
                return None, el, wall, attempts, f"scrape returned no markdown (error_code={getattr(mdo, 'error_code', None)})"
            return md, el, wall, attempts, None
        except Exception as e:
            el = time.perf_counter() - t0
            wall += el
            info = classify(e)
            attempts.append({"attempt": attempt + 1, "status": info["status"], "error": info["message"],
                             "elapsed_s": round(el, 3)})
            if info["retryable"] and attempt < ctx.max_retries:
                delay = backoff_delay(attempt, info["retry_after"])
                wall += delay
                log(f"[retry] context.dev scrape: attempt {attempt + 1} failed ({info['message'][:160]}); "
                    f"sleeping {delay:.1f}s")
                time.sleep(delay)
                attempt += 1
                continue
            return None, el, wall, attempts, info["message"]


def suite_web(ctx, tg):
    url = ctx.web_url
    msgs = [{"role": "user", "content": f"Summarise this page: {url}"}]
    c1 = llm_call(ctx, tg, msgs, tools=[SCRAPE_TOOL])
    base = {"web_url": url, "scrape_s": None, "llm_s": None}
    if c1["error"]:
        return {**call_fields(c1), **base, "check_ok": False}
    if not c1["tool_calls"]:
        return {**call_fields(c1), **base, "tool_called": False, "check_ok": False,
                "error": "model did not call scrape_page", "content_preview": strip_think(c1["content"])[:300]}
    tc = c1["tool_calls"][0]
    try:
        scrape_url = json.loads(tc["arguments"]).get("url") or url
    except json.JSONDecodeError:
        scrape_url = url
    md, scrape_s, scrape_wall, s_attempts, s_err = scrape_with_retries(ctx, scrape_url)
    s_retries = len(s_attempts) - 1
    s_429 = sum(1 for a in s_attempts if a.get("status") == 429)
    if s_err:
        f = call_fields(c1)
        f.update(error=f"scrape failed: {s_err}", retries=f["retries"] + s_retries, n429=f["n429"] + s_429,
                 attempts=f["attempts"] + [{"scrape": a} for a in s_attempts])
        return {**f, **base, "tool_called": True, "scrape_s": scrape_s, "check_ok": False}
    md_cut = md[: ctx.web_max_chars]
    tc_id = tc["id"] or "call_0"
    msgs += [{"role": "assistant", "content": c1["content"] or None, "tool_calls": [
                 {"id": tc_id, "type": "function", "function": {"name": tc["name"], "arguments": tc["arguments"]}}]},
             {"role": "tool", "tool_call_id": tc_id, "content": md_cut}]
    # turn 2 must be a written summary: tools stay declared (some servers require that) but are disabled
    c2 = llm_call(ctx, tg, msgs, tools=[SCRAPE_TOOL], tool_choice="none")
    f2 = call_fields(c2)
    llm_total = (c1["total_s"] or 0) + (c2["total_s"] or 0)
    out_tokens = (c1["output_tokens"] or 0) + (c2["output_tokens"] or 0)
    text = strip_think(c2["content"])
    return {
        **f2,
        "ttft_s": c1["ttft_s"],               # turn 1: time to first tool-call chunk
        "ttft_answer_s": (c1["total_s"] or 0) + scrape_s + (c2["ttft_s"] or 0) if c2["ttft_s"] else None,
        "total_s": llm_total + scrape_s,      # end to end, throttle waits excluded
        "scrape_s": scrape_s, "llm_s": llm_total, "scrape_chars": len(md), "scrape_chars_sent": len(md_cut),
        "output_tokens": out_tokens, "tokens_estimated": c1["tokens_estimated"] or c2["tokens_estimated"],
        "tps_e2e": out_tokens / (llm_total + scrape_s) if out_tokens else None,
        "retries": c1["retries"] + c2["retries"] + s_retries, "n429": c1["n429"] + c2["n429"] + s_429,
        "attempts": c1["attempts"] + [{"scrape": a} for a in s_attempts] + c2["attempts"],
        "throttle_wait_s": c1["throttle_wait_s"] + c2["throttle_wait_s"],
        "reasoning_seen": c1["reasoning_seen"] or c2["reasoning_seen"],
        "prompt_tokens": (c1["prompt_tokens"] or 0) + (c2["prompt_tokens"] or 0) or None,
        "tool_called": True,
        "check_ok": c2["error"] is None and len(text) > 50, "content_preview": text[:300],
    }


SUITE_FN = {"chat": suite_chat, "tools": suite_tools, "advice": suite_advice, "vision": suite_vision, "web": suite_web}


# --------------------------------------------------------------------------- environment

def collect_env() -> dict:
    now = dt.datetime.now().astimezone()
    iana = os.environ.get("TZ")
    if not iana:
        try:
            iana = os.path.realpath("/etc/localtime").split("zoneinfo/")[-1]
        except OSError:
            iana = None
    env = {"local_tz_abbrev": now.tzname(), "local_tz_iana": iana, "utc_offset": str(now.utcoffset()),
           "python": platform.python_version(), "openai_sdk": openai.__version__, "os": platform.platform()}
    try:  # public IP is looked up but NOT stored; only coarse location
        r = httpx.get("https://ipinfo.io/json", timeout=6).json()
        env["public_location"] = {k: r.get(k) for k in ("country", "region", "city", "org", "timezone")}
    except Exception as e:
        env["public_location"] = {"error": redact(e)[:120]}
    return env


# --------------------------------------------------------------------------- run command

def fmt(x, nd=2):
    return "-" if x is None else f"{x:.{nd}f}"


def cmd_run(args):
    cfg = load_config(args.config)
    st = cfg["settings"]
    suites = [s.strip() for s in args.suite.split(",") if s.strip()]
    bad = [s for s in suites if s not in SUITES]
    if bad:
        raise SystemExit(f"unknown suite(s) {bad}; choose from {SUITES}")
    targets = usable_targets(cfg, args.targets.split(",") if args.targets else None)
    if not targets:
        raise SystemExit("No runnable targets. Fill model_id in config.yaml and set API keys in .env "
                         "(see README; `python bench.py list-models` shows available IDs).")
    if "web" in suites and not os.environ.get("CONTEXT_DEV_API_KEY"):
        log("[skip] suite 'web': CONTEXT_DEV_API_KEY is not set")
        suites.remove("web")
    ctx = SimpleNamespace(
        clients={t["name"]: OpenAI(base_url=t["base_url"], api_key=os.environ[t["api_key_env"]], max_retries=0,
                                   timeout=httpx.Timeout(args.timeout, connect=10.0)) for t in targets},
        limiter=RateLimiter(cfg["rate_limits_per_minute"]), max_retries=args.max_retries,
        max_tokens=args.max_tokens or st.get("max_tokens", 1024), no_think=args.no_think,
        no_usage=set(), warned_nothink=set(), scraper=None,
        web_url=st.get("web_url"), web_max_chars=int(st.get("web_max_chars", 12000)),
        app_data=ROOT / st.get("app_data", "fixtures/app_data.json"), image_url=None)
    if "vision" in suites:
        img = ROOT / st.get("image", "fixtures/food.jpg")
        if img.exists():
            ctx.image_url = image_data_url(img)
        else:
            log(f"[skip] suite 'vision': {img} not found")
            suites.remove("vision")
    if "web" in suites and not ctx.web_url:
        raise SystemExit("settings.web_url is not set in config.yaml")
    if not suites:
        raise SystemExit("nothing to run")

    env = collect_env()
    run_id = uuid.uuid4().hex[:8]
    out_dir = ROOT / args.results_dir
    out_dir.mkdir(exist_ok=True)
    out_path = out_dir / f"{dt.date.today().isoformat()}.jsonl"
    log(f"run {run_id}: suites={suites} runs={args.runs} targets={[t['name'] for t in targets]}")
    log(f"env: tz={env['local_tz_abbrev']} ({env['local_tz_iana']}), public location={env['public_location']}")
    log(f"writing raw requests to {out_path}")

    def write(rec):
        base = {"run_id": run_id, "ts_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
                "ts_local": dt.datetime.now().astimezone().isoformat(), "env": env,
                "no_think": args.no_think, "max_tokens": ctx.max_tokens}
        with out_path.open("a") as f:
            f.write(json.dumps({**base, **rec}, default=str, ensure_ascii=False) + "\n")

    def execute(tg, suite, run_idx, warmup=False):
        meta = {"suite": suite, "run_index": run_idx, "warmup": warmup, "target": tg["name"],
                "provider": tg["provider"], "model_id": tg["model_id"], "base_url": tg["base_url"]}
        try:
            res = SUITE_FN[suite](ctx, tg)
        except Exception as e:  # harness bug or unexpected failure: record it, keep going
            res = {"error": f"harness: {type(e).__name__}: {redact(e)}"[:400], "check_ok": False}
        rec = {**meta, **res}
        write(rec)
        flag = "ERROR " + str(rec["error"])[:140] if rec.get("error") else ""
        log(f"  {'warmup' if warmup else suite:7s} run {run_idx} {tg['name']:38s} ttft={fmt(rec.get('ttft_s'))}s "
            f"total={fmt(rec.get('total_s'))}s tok/s={fmt(rec.get('tps'), 1)} "
            f"{'think ' if rec.get('reasoning_seen') else ''}"
            f"{'retries=' + str(rec['retries']) + ' ' if rec.get('retries') else ''}"
            f"{'429s=' + str(rec['n429']) + ' ' if rec.get('n429') else ''}{flag}")

    # warm-up: one throwaway chat request per target, recorded but flagged and excluded from reports
    log("warming up (excluded from results)...")
    for tg in targets:
        execute(tg, "chat", 0, warmup=True)
        time.sleep(random.uniform(args.pause_min, args.pause_max))

    jobs = []
    for suite in suites:
        elig = [t for t in targets if not SUITE_REQUIRES[suite] or t.get(SUITE_REQUIRES[suite])]
        if not elig:
            log(f"[skip] suite '{suite}': no target has {SUITE_REQUIRES[suite]}: true")
            continue
        for r in range(1, args.runs + 1):
            jobs.extend((tg, suite, r) for tg in elig)       # interleaved: A, B, A, B ...
    log(f"{len(jobs)} requests queued")
    try:
        for i, (tg, suite, r) in enumerate(jobs, 1):
            execute(tg, suite, r)
            if i < len(jobs):
                time.sleep(random.uniform(args.pause_min, args.pause_max))
    except KeyboardInterrupt:
        log("interrupted; results so far are saved")
    log(f"done. Next: python bench.py report --file {out_path.relative_to(ROOT)}")


# --------------------------------------------------------------------------- list-models

def http_get(url: str, key: str | None, params: dict | None = None):
    h = {"Authorization": f"Bearer {key}"} if key else {}
    r = httpx.get(url, headers=h, params=params, timeout=30)
    try:
        return r.status_code, r.json()
    except ValueError:
        return r.status_code, redact(r.text)[:300]


def show_err(label: str, status, body):
    print(f"  ! {label}: HTTP {status}: {redact(json.dumps(body) if not isinstance(body, str) else body)[:300]}")


def cmd_list_models(args):
    cfg = load_config(args.config)
    flt = (args.filter or "").lower()
    keep = lambda *fields: not flt or any(flt in str(f).lower() for f in fields)
    seen = set()
    for t in cfg["targets"]:
        if t["provider"] in seen:
            continue
        seen.add(t["provider"])
        key = os.environ.get(t["api_key_env"])
        print(f"\n=== {t['provider']} ===")
        if t["provider"] == "bedrock":
            region = os.environ.get("BEDROCK_REGION")
            if not (key and region):
                print("  BEDROCK_API_KEY and BEDROCK_REGION must be set in .env")
                continue
            print(f"  bedrock-runtime has NO GET /models (AWS docs). Using the control plane instead, region {region}.")
            ctl = f"https://bedrock.{region}.amazonaws.com"
            print("\n  [ListFoundationModels]  modelId | provider | input modalities | inference types")
            s, b = http_get(f"{ctl}/foundation-models", key)
            if s == 200:
                for m in sorted(b.get("modelSummaries", []), key=lambda m: m["modelId"]):
                    if keep(m["modelId"], m.get("modelName"), m.get("providerName")):
                        print(f"  {m['modelId']} | {m.get('providerName')} | {','.join(m.get('inputModalities', []))} | "
                              f"{','.join(m.get('inferenceTypesSupported', []))}")
            else:
                show_err("ListFoundationModels", s, b)
            print("\n  [ListInferenceProfiles]  use these IDs when a model is not ON_DEMAND in this region")
            token, rows = None, []
            while True:
                s, b = http_get(f"{ctl}/inference-profiles", key,
                                {"maxResults": 1000, **({"nextToken": token} if token else {})})
                if s != 200:
                    show_err("ListInferenceProfiles", s, b)
                    break
                rows += b.get("inferenceProfileSummaries", [])
                token = b.get("nextToken")
                if not token:
                    break
            for p in sorted(rows, key=lambda p: p["inferenceProfileId"]):
                if keep(p["inferenceProfileId"], p.get("inferenceProfileName")):
                    print(f"  {p['inferenceProfileId']} | {p.get('inferenceProfileName')} | {p.get('type')}")
            mantle = f"https://bedrock-mantle.{region}.api.aws/v1/models"
            print(f"\n  [bedrock-mantle GET /v1/models]  different endpoint than bedrock-runtime; IDs may not apply there")
            s, b = http_get(mantle, key)
            if s == 200:
                for m in sorted(b.get("data", []), key=lambda m: m["id"]):
                    if keep(m["id"]):
                        print(f"  {m['id']}")
            else:
                show_err("bedrock-mantle /v1/models", s, b)
        else:
            url = expand_env(t["base_url"]).rstrip("/") + "/models"
            s, b = http_get(url, key)
            if s != 200:
                show_err(f"GET {url}", s, b)
                continue
            for m in sorted(b.get("data", []), key=lambda m: m["id"]):
                if keep(m["id"], m.get("owned_by")):
                    print(f"  {m['id']}")


# --------------------------------------------------------------------------- report

def pct(vals: list[float], p: float):
    if not vals:
        return None
    s = sorted(vals)
    k = (len(s) - 1) * p / 100
    f = int(k)
    c = min(f + 1, len(s) - 1)
    return s[f] + (s[c] - s[f]) * (k - f)


def quality(suite: str, ok: list[dict]) -> str:
    n = len(ok)
    cnt = lambda key: sum(1 for r in ok if r.get(key))
    if suite == "chat":
        return f"2-3 sentences {cnt('check_ok')}/{n}"
    if suite == "tools":
        return f"json {cnt('args_json_valid')}/{n} schema {cnt('args_schema_ok')}/{n} expected {cnt('expected_call')}/{n}"
    if suite == "vision":
        return f"json {cnt('json_valid')}/{n}"
    if suite == "web":
        sc = pct([r["scrape_s"] for r in ok if r.get("scrape_s") is not None], 50)
        ll = pct([r["llm_s"] for r in ok if r.get("llm_s") is not None], 50)
        return f"scrape med {fmt(sc)}s llm med {fmt(ll)}s answered {cnt('check_ok')}/{n}"
    return f"answered {cnt('check_ok')}/{n}"


def cmd_report(args):
    rdir = ROOT / args.results_dir
    files = sorted(rdir.glob("*.jsonl"))
    if args.file:
        files = [Path(args.file)]
    elif not args.all and files:
        files = files[-1:]
    if not files:
        raise SystemExit(f"no result files in {rdir}")
    rows = [json.loads(l) for f in files for l in f.read_text().splitlines() if l.strip()]
    print(f"files: {', '.join(str(f) for f in files)}   ({len(rows)} raw requests, warm-ups excluded below)")
    env = next((r["env"] for r in rows if r.get("env")), {})
    if env:
        loc = env.get("public_location", {})
        print(f"client: {loc.get('city')}, {loc.get('region')}, {loc.get('country')} ({loc.get('org')}); "
              f"tz {env.get('local_tz_abbrev')} / {env.get('local_tz_iana')}")
    rows = [r for r in rows if not r.get("warmup")]
    hdr = ["target", "n", "err", "chk!", "429", "rty", "TTFT med", "p90", "vis med", "total med", "p90",
           "tok/s med", "p90", "e2e tok/s", "think", "quality"]
    for suite in SUITES:
        sr = [r for r in rows if r["suite"] == suite]
        if not sr:
            continue
        print(f"\n== {suite} ==  (times in seconds; stats over error-free requests; TTFT"
              f"{' = first tool-call chunk' if suite == 'tools' else ' = first output token incl. reasoning'};"
              f" vis = first visible/non-reasoning output)")
        table = []
        for name in sorted({r["target"] for r in sr}):
            tr = [r for r in sr if r["target"] == name]
            ok = [r for r in tr if not r.get("error")]
            tt = "ttft_tool_s" if suite == "tools" else "ttft_s"
            col = lambda k, rs=ok: [r[k] for r in rs if r.get(k) is not None]
            ttft = col(tt) or col("ttft_s")
            table.append([name, len(tr), len(tr) - len(ok), sum(1 for r in ok if r.get("check_ok") is False),
                          sum(r.get("n429") or 0 for r in tr), sum(r.get("retries") or 0 for r in tr),
                          fmt(pct(ttft, 50)), fmt(pct(ttft, 90)), fmt(pct(col("ttfc_s"), 50)),
                          fmt(pct(col("total_s"), 50)), fmt(pct(col("total_s"), 90)),
                          fmt(pct(col("tps"), 50), 1), fmt(pct(col("tps"), 90), 1), fmt(pct(col("tps_e2e"), 50), 1),
                          f"{sum(1 for r in ok if r.get('reasoning_seen'))}/{len(ok)}", quality(suite, ok)])
        widths = [max(len(str(x)) for x in [h] + [row[i] for row in table]) for i, h in enumerate(hdr)]
        line = lambda cells: "  ".join(str(c).ljust(w) if i in (0, len(hdr) - 1) else str(c).rjust(w)
                                       for i, (c, w) in enumerate(zip(cells, widths)))
        print(line(hdr))
        print("  ".join("-" * w for w in widths))
        for row in table:
            print(line(row))
        errs = [(r["target"], r["error"]) for r in sr if r.get("error")]
        for tname, e in errs[:5]:
            print(f"  ! {tname}: {str(e)[:160]}")
        if len(errs) > 5:
            print(f"  ! ... and {len(errs) - 5} more errors (see raw JSONL)")
    print("\nerr = request failed after retries; chk! = completed but failed the suite check; "
          "429/rty = totals across all attempts; think = requests where reasoning tokens appeared.\n"
          "tok/s = (tokens-1)/(last chunk - first chunk): inflated when a provider delivers the stream in bursts. "
          "e2e tok/s = output tokens / total time, comparable across providers.")


# --------------------------------------------------------------------------- main

def main():
    load_dotenv(ROOT / ".env")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", nargs="?", default="run", choices=["run", "report", "list-models"])
    p.add_argument("--suite", default="chat", help=f"comma list of {SUITES}")
    p.add_argument("--runs", type=int, default=5)
    p.add_argument("--targets", help="comma list of target names or providers to include")
    p.add_argument("--config", default=str(ROOT / "config.yaml"))
    p.add_argument("--results-dir", default="results")
    p.add_argument("--no-think", action="store_true", help="apply each target's thinking_off_extra_body")
    p.add_argument("--max-tokens", type=int)
    p.add_argument("--max-retries", type=int, default=3)
    p.add_argument("--timeout", type=float, default=120.0)
    p.add_argument("--pause-min", type=float, default=0.5)
    p.add_argument("--pause-max", type=float, default=2.0)
    p.add_argument("--filter", help="list-models: case-insensitive substring filter")
    p.add_argument("--file", help="report: a specific results file")
    p.add_argument("--all", action="store_true", help="report: merge every file in results/")
    args = p.parse_args()
    {"run": cmd_run, "report": cmd_report, "list-models": cmd_list_models}[args.command](args)


if __name__ == "__main__":
    main()
