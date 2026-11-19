"""One-off: run every fixture meal photo through the shortlisted vision models.

    .venv/bin/python vision_multi.py [--runs 2] [--models kimi,llama]

Writes results/vision-multi/<UTC timestamp>.jsonl. Keys come from .env and are never printed.
One thread per model; requests within a model are sequential.
"""
import argparse, base64, json, os, re, threading, time
from datetime import datetime, timezone
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv(".env", override=True)
PROMPT = ('Identify the food in this image. Reply with ONLY JSON of this shape: '
          '{"items":[{"name":str,"estimated_portion":str,"estimated_kcal":number}],"total_kcal":number}')
IMAGES = ["food.jpg", "okro.jpeg", "rice.jpeg", "rice and stew.jpeg", "Spaghetti-and-meatballs-7.jpg"]
REGION = os.environ.get("BEDROCK_REGION", "us-east-1")
MODELS = [  # (label, api, model_id)
    ("nv/kimi-k3.1-pro", "nvidia", "moonshotai/kimi-k3.1-pro"),
    ("nv/gemma-4-31b", "nvidia", "google/gemma-4-31b-it"),
    ("nv/nemotron-3.5-super-vl", "nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"),
    ("br/qwen3-vl-235b", "bedrock-openai", "qwen.qwen3-vl-235b-a22b"),
    ("br/llama4-maverick", "bedrock-converse", "us.meta.llama4-maverick-17b-instruct-v1:0"),
]


def call(api, model, img_path):
    raw = img_path.read_bytes()
    b64 = base64.b64encode(raw).decode()
    if api == "bedrock-converse":
        url = f"https://bedrock-runtime.{REGION}.amazonaws.com/model/{model}/converse"
        body = {"messages": [{"role": "user", "content": [
            {"text": PROMPT}, {"image": {"format": "jpeg", "source": {"bytes": b64}}}]}],
            "inferenceConfig": {"maxTokens": 4096}}
        key = os.environ["BEDROCK_API_KEY"]
    else:
        url = {"nvidia": "https://integrate.api.nvidia.com/v1/chat/completions",
               }.get(api, f"https://bedrock-runtime.{REGION}.amazonaws.com/openai/v1/chat/completions")
        key = os.environ[{"nvidia": "NVIDIA_API_KEY"}.get(api, "BEDROCK_API_KEY")]
        body = {"model": model, "max_tokens": 8192, "messages": [{"role": "user", "content": [
            {"type": "text", "text": PROMPT},
            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}}]}]}
    t = time.perf_counter()
    r = httpx.post(url, headers={"Authorization": f"Bearer {key}"}, json=body, timeout=240)
    dt = time.perf_counter() - t
    rec = {"status": r.status_code, "total_s": round(dt, 2), "image_bytes": len(raw)}
    if r.status_code != 200:
        return {**rec, "error": r.text[:300]}
    j = r.json()
    if api == "bedrock-converse":
        u = j.get("usage", {})
        text = " ".join(c.get("text", "") for c in j["output"]["message"]["content"])
        return {**rec, "in": u.get("inputTokens"), "out": u.get("outputTokens"), "content": text}
    u, msg = j.get("usage") or {}, j["choices"][0]["message"]
    return {**rec, "in": u.get("prompt_tokens"), "out": u.get("completion_tokens"),
            "reasoning": (u.get("completion_tokens_details") or {}).get("reasoning_tokens"),
            "finish": j["choices"][0].get("finish_reason"), "content": msg.get("content") or ""}


def parse(text):
    s = re.sub(r"<think>.*?</think>", "", text, flags=re.S).split("</think>")[-1]
    a, b = s.find("{"), s.rfind("}")
    try:
        j = json.loads(s[a:b + 1])
        return [i.get("name") for i in j.get("items", [])], j.get("total_kcal")
    except Exception:
        return None, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--runs", type=int, default=2)
    ap.add_argument("--models", default="", help="comma list of label substrings, e.g. kimi,llama")
    args = ap.parse_args()
    want = [w for w in args.models.split(",") if w]
    models = [m for m in MODELS if not want or any(w in m[0] for w in want)]
    out_dir = Path("results/vision-multi"); out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.jsonl"
    lock = threading.Lock()

    def worker(label, api, model):
        for img in IMAGES:
            for run in range(args.runs):
                try:
                    rec = call(api, model, Path("fixtures") / img)
                except Exception as e:
                    rec = {"error": f"{type(e).__name__}: {e}"[:300]}
                names, kcal = parse(rec.get("content", "")) if "content" in rec else (None, None)
                rec = {"model": label, "image": img, "run": run, **rec, "items": names, "total_kcal": kcal}
                with lock:
                    out.open("a").write(json.dumps(rec) + "\n")
                    print(f"{label:26} {img:30} run{run} {rec.get('total_s', '-')}s "
                          f"{'ERR ' + rec['error'][:80] if 'error' in rec else names} kcal={kcal}", flush=True)
                time.sleep(1.5)

    threads = [threading.Thread(target=worker, args=m) for m in models]
    for t in threads: t.start()
    for t in threads: t.join()
    print("wrote", out)


if __name__ == "__main__":
    main()
