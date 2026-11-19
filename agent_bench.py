"""Agent benchmark: full tool loops on cheap Bedrock models, scored per task.

    .venv/bin/python agent_bench.py [--runs 3] [--models substr,substr]

Each task runs the real assistant loop: the model gets the app's tools, read tools return fixture data,
write tools return {"status": "proposed"} (the approval flow), and the loop continues until the model
answers with no tool calls (max 6 model calls). Writes results/agent/<UTC timestamp>.jsonl.
Keys come from .env and are never printed.
"""
import argparse, json, os, re, threading, time
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI

load_dotenv(".env", override=True)
REGION = os.environ.get("BEDROCK_REGION", "us-east-1")
DATA = json.loads(Path("fixtures/app_data.json").read_text())

# (label, model_id, $ per 1M input, $ per 1M output, extra request body)  prices: AWS public list, us-east-1
MODELS = [
    ("nemotron-nano-3-30b", "nvidia.nemotron-nano-3-30b", 0.06, 0.24, {}),
    ("gpt-oss-20b", "openai.gpt-oss-20b-1:0", 0.07, 0.30, {}),
    ("glm-4.7-flash", "zai.glm-4.7-flash", 0.07, 0.40, {}),
    ("gpt-oss-120b", "openai.gpt-oss-120b-1:0", 0.15, 0.60, {}),
    ("qwen3-32b", "qwen.qwen3-32b-v1:0", 0.15, 0.60, {}),
    ("nemotron-super-3-120b", "nvidia.nemotron-super-3-120b", 0.15, 0.65, {}),
    ("ministral-3-14b", "mistral.ministral-3-14b-instruct", 0.20, 0.20, {}),
    ("qwen3-next-80b", "qwen.qwen3-next-80b-a3b", 0.14, 1.20, {}),
]


def fn(name, desc, props, req):
    return {"type": "function", "function": {"name": name, "description": desc, "parameters": {
        "type": "object", "properties": props, "required": req}}}


S = {"type": "string"}
TOOLS = [
    fn("get_goals", "List the user's goals with targets and weekly budgets.", {}, []),
    fn("get_weighins", "List weekly weigh-ins (date, kg), oldest first.", {}, []),
    fn("get_meals", "Meals logged on a date, with kcal and the day total.", {"date": {**S, "description": "YYYY-MM-DD"}}, ["date"]),
    fn("get_timetable", "Weekly timetable blocks per day.", {}, []),
    fn("update_goal", "Change a goal's weekly hours or sessions. Needs user approval.",
       {"name": {**S, "description": "Goal name exactly as returned by get_goals"},
        "weekly_hours": {"type": "number"}, "sessions_per_week": {"type": "integer"}}, ["name"]),
    fn("move_block", "Move a timetable block to a new start time. Needs user approval.",
       {"day": {**S, "description": "Mon..Sun"}, "block": {**S, "description": "Block name, e.g. Gym"},
        "new_start": {**S, "description": "24h HH:MM"}}, ["day", "block", "new_start"]),
    fn("log_meal", "Log a meal. Needs user approval.",
       {"date": {**S, "description": "YYYY-MM-DD"}, "slot": {"type": "string", "enum": ["breakfast", "lunch", "dinner", "snack"]},
        "food": S, "kcal": {"type": "number"}}, ["date", "slot", "food", "kcal"]),
]
SYSTEM = ("You are the assistant inside the user's personal productivity and fitness app. Today is Sunday 2026-11-15, "
          "timezone Africa/Lagos. Use the tools to read the user's data before answering questions about it. "
          "Write tools only propose a change; the user approves it in the app. Keep replies short and specific.")


def run_tool(name, args):
    if name == "get_goals": return DATA["goals"]
    if name == "get_weighins": return DATA["weigh_ins"]
    if name == "get_timetable": return DATA["timetable"]
    if name == "get_meals":
        day = next((m for m in DATA["meals_last_14_days"] if m["date"] == args.get("date")), None)
        return day or {"date": args.get("date"), "meals": [], "note": "nothing logged"}
    return {"status": "proposed", "awaiting_user_approval": True, "change": {"tool": name, **args}}


def calls_named(calls, name):
    return [c["args"] for c in calls if c["name"] == name]


# Each task: prompt and a check(calls, final_text) -> (ok, note)
def chk_move_and_budget(calls, text):
    mv = [a for a in calls_named(calls, "move_block") if str(a.get("day", "")).lower().startswith("wed")
          and "gym" in str(a.get("block", "")).lower() and str(a.get("new_start", "")).startswith("18")]
    ug = [a for a in calls_named(calls, "update_goal") if "data science" in str(a.get("name", "")).lower()
          and a.get("weekly_hours") == 7]
    return bool(mv and ug), f"move_block ok={bool(mv)} update_goal ok={bool(ug)}"


def chk_kcal_on_date(calls, text):
    asked = any(a.get("date") == "2026-11-10" for a in calls_named(calls, "get_meals"))
    said = bool(re.search(r"2[,.\s]?041", text))
    return asked and said, f"get_meals(2026-11-10)={asked} answer has 2041={said}"


def chk_on_track(calls, text):
    read = bool(calls_named(calls, "get_weighins")) and bool(calls_named(calls, "get_goals"))
    behind = bool(re.search(r"\b(not on track|behind|off track|too slow|slower|won't|will not|unlikely|short of|not quite)\b", text, re.I))
    return read and behind, f"read weigh-ins+goals={read} says behind={behind}"


def chk_log_meal(calls, text):
    lm = [a for a in calls_named(calls, "log_meal") if a.get("slot") == "lunch" and a.get("kcal") == 900
          and a.get("date") == "2026-11-15"]
    return bool(lm), f"log_meal ok={bool(lm)}"


def chk_no_tools(calls, text):
    return not calls and len(text) > 20, f"tool calls={len(calls)}"


TASKS = [
    ("move+budget", "Move my Wednesday gym session to 18:00 and raise my data science course to 7 hours a week.", chk_move_and_budget),
    ("kcal-on-date", "How many calories did I eat on 10 November?", chk_kcal_on_date),
    ("on-track", "Am I losing weight fast enough to hit my target weight by the target date?", chk_on_track),
    ("log-meal", "Log lunch: 2 wraps of eba with egusi soup, about 900 kcal.", chk_log_meal),
    ("chat", "Give me one tip to sleep better tonight.", chk_no_tools),
]


def run_task(client, model_id, extra, prompt):
    msgs = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}]
    calls, steps, tin, tout, t0 = [], [], 0, 0, time.perf_counter()
    for _ in range(6):
        ts = time.perf_counter()
        r = client.chat.completions.create(model=model_id, messages=msgs, tools=TOOLS, max_tokens=4096, extra_body=extra or None)
        steps.append(round(time.perf_counter() - ts, 2))
        u = r.usage
        tin += (u.prompt_tokens or 0) if u else 0
        tout += (u.completion_tokens or 0) if u else 0
        m = r.choices[0].message
        tcs = m.tool_calls or []
        if not tcs:
            text = re.sub(r"<think>.*?</think>", "", m.content or "", flags=re.S).strip()
            return {"total_s": round(time.perf_counter() - t0, 2), "steps_s": steps, "in": tin, "out": tout,
                    "calls": calls, "final": text, "finish": r.choices[0].finish_reason}
        msgs.append({"role": "assistant", "content": m.content or "", "tool_calls": [
            {"id": t.id, "type": "function", "function": {"name": t.function.name, "arguments": t.function.arguments}} for t in tcs]})
        for t in tcs:
            try:
                args = json.loads(t.function.arguments or "{}")
            except json.JSONDecodeError:
                args = {"_invalid_json": t.function.arguments}
            calls.append({"name": t.function.name, "args": args})
            msgs.append({"role": "tool", "tool_call_id": t.id, "content": json.dumps(run_tool(t.function.name, args))})
    return {"total_s": round(time.perf_counter() - t0, 2), "steps_s": steps, "in": tin, "out": tout,
            "calls": calls, "final": "", "finish": "max_steps"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--models", default="")
    args = ap.parse_args()
    want = [w for w in args.models.split(",") if w]
    models = [m for m in MODELS if not want or any(w in m[0] for w in want)]
    client = OpenAI(base_url=f"https://bedrock-runtime.{REGION}.amazonaws.com/openai/v1",
                    api_key=os.environ["BEDROCK_API_KEY"], max_retries=2, timeout=180)
    out_dir = Path("results/agent"); out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.jsonl"
    lock = threading.Lock()

    def worker(label, model_id, pin, pout, extra):
        for run in range(args.runs):
            for task, prompt, check in TASKS:
                try:
                    res = run_task(client, model_id, extra, prompt)
                    ok, note = check(res["calls"], res["final"])
                    res["cost_usd"] = (res["in"] * pin + res["out"] * pout) / 1e6
                except Exception as e:
                    res, ok, note = {"error": f"{type(e).__name__}: {e}"[:300]}, False, "error"
                rec = {"model": label, "model_id": model_id, "task": task, "run": run, "ok": ok, "note": note, **res}
                with lock:
                    out.open("a").write(json.dumps(rec) + "\n")
                    print(f"{label:22} {task:13} run{run} {'PASS' if ok else 'FAIL'} {res.get('total_s', '-')}s "
                          f"steps={res.get('steps_s')} {note}"[:220], flush=True)
                    if "error" in res:
                        print("   ", res["error"][:200], flush=True)
                if "error" in res and ("404" in res["error"] or "403" in res["error"]):
                    return  # model not usable on this route/account
                time.sleep(0.5)

    threads = [threading.Thread(target=worker, args=m) for m in models]
    for t in threads: t.start()
    for t in threads: t.join()
    print("wrote", out)


if __name__ == "__main__":
    main()
