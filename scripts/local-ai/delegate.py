#!/usr/bin/env python3
"""
Delegate a task to a local Ollama model and print only a short summary.

Purpose: let Claude (leader) hand bulk/mechanical work to local models so
Claude reads a few lines instead of generating whole files itself.

Examples (run from the repo root on the master PC):
  python scripts/local-ai/delegate.py --ping
  python scripts/local-ai/delegate.py --role coder --files apps/x/Foo.tsx \
      --write-to apps/x/Foo.tsx --task "Extract the history list into HistoryList.tsx props-only, keep behaviour"
  python scripts/local-ai/delegate.py --role thai --task "Write 5 push notification texts for rain delays"
  python scripts/local-ai/delegate.py --role summarizer --files big.log --task "List errors and their counts"

Env overrides: OLLAMA_HOST (default http://localhost:11434),
LOCAL_CODER_MODEL (default qwen2.5-coder:32b), LOCAL_THAI_MODEL (default typhoon).
"""
import argparse, json, os, re, subprocess, sys, time, urllib.request
from pathlib import Path

# Windows consoles default to cp1252/cp874 and cannot encode check marks or Thai
# text. Force UTF-8 so --ping and role output never crash mid-run.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass

HOST = os.environ.get("OLLAMA_HOST", "http://localhost:11434").rstrip("/")
CODER = os.environ.get("LOCAL_CODER_MODEL", "qwen2.5-coder:32b")
THAI = os.environ.get("LOCAL_THAI_MODEL", "typhoon")
OUT_DIR = Path(".ai-out")
MAX_FILE_CHARS = 60000  # keep prompts inside the local model's context window

ROLES = {
    "coder": (CODER, "You are a senior TypeScript/NestJS/Next.js engineer. Follow the task exactly. "
              "Do not change behaviour that the task does not mention. No placeholders, no TODOs."),
    "tester": (CODER, "You write focused tests (node:test or Playwright as appropriate) for the given code. "
               "Cover happy path, edge cases and failures. Output only the test file."),
    "reviewer": (CODER, "You review code changes. List only concrete problems as "
                 "'file:line - severity - issue - fix', max 15 lines. Say 'NO ISSUES' if none."),
    "thai": (THAI, "คุณเป็นนักเขียนภาษาไทยสำหรับแอปเรียกวินมอเตอร์ไซค์ เขียนกระชับ สุภาพ เข้าใจง่าย"),
    "summarizer": (CODER, "Summarize the input for an engineer in at most 20 short lines. "
                   "Keep exact names, numbers, file paths and errors."),
}

def call(model: str, system: str, prompt: str, num_ctx: int) -> str:
    body = {"model": model, "system": system, "prompt": prompt, "stream": False,
            "options": {"temperature": 0.2, "num_ctx": num_ctx}}
    req = urllib.request.Request(f"{HOST}/api/generate", data=json.dumps(body).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=1800) as r:
        return json.loads(r.read().decode("utf-8")).get("response", "")

def list_models() -> list[str]:
    with urllib.request.urlopen(f"{HOST}/api/tags", timeout=5) as r:
        return [m["name"] for m in json.loads(r.read().decode("utf-8")).get("models", [])]


def model_available(want: str, names: list[str]) -> bool:
    return any(n == want or n.startswith(want + ":") for n in names)


def suggest_model(want: str, names: list[str]) -> str | None:
    # Never suggest embedding-only models for chat/code work.
    embed_hints = ("embed", "minilm", "bge", "nomic", "e5-")
    pool = [n for n in names if not any(h in n.lower() for h in embed_hints)] or names
    base = want.split(":")[0].lower()
    family = [n for n in pool if base in n.lower() or n.lower() in base]
    if family:
        return sorted(family, key=len)[-1]
    chat = [n for n in pool if any(k in n.lower() for k in ("qwen", "llama", "mistral", "gemma", "phi"))]
    return sorted(chat)[0] if chat else (sorted(pool)[0] if pool else None)


def ping() -> int:
    try:
        names = list_models()
    except Exception as e:
        print("FAIL ollama not reachable:", e)
        return 1

    print("OK ollama:", HOST)
    if not names:
        print("  FAIL no models installed. Run: ollama pull", CODER)
        return 1

    ready = True
    for role, want in (("coder", CODER), ("thai", THAI)):
        if model_available(want, names):
            print(f"  OK {role}: {want}")
            continue
        ready = False
        alt = suggest_model(want, names)
        print(f"  MISSING {role}: {want}  (run: ollama pull {want})")
        if alt:
            env = f"LOCAL_{role.upper()}_MODEL"
            print(f"    installed alternative: {alt}  ->  set {env}={alt}")

    print("  installed:", ", ".join(sorted(names)))
    return 0 if ready else 1

def extract_code(text: str) -> str:
    blocks = re.findall(r"```[\w.+-]*\n(.*?)```", text, re.S)
    return max(blocks, key=len) if blocks else text

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--role", choices=ROLES)
    ap.add_argument("--task")
    ap.add_argument("--files", nargs="*", default=[])
    ap.add_argument("--write-to", help="overwrite this file with the model's single code block")
    ap.add_argument("--ctx", type=int, default=32768)
    ap.add_argument("--ping", action="store_true")
    a = ap.parse_args()
    if a.ping:
        return ping()
    if not a.role or not a.task:
        ap.error("--role and --task are required")

    model, system = ROLES[a.role]
    # Auto-fall back to an installed chat/code model so delegation still works
    # when the configured model is not pulled yet. The warning keeps quality
    # expectations honest.
    try:
        names = list_models()
        if names and not model_available(model, names):
            alt = suggest_model(model, names)
            if alt:
                print(f"WARN {model} is not installed; using {alt}. "
                      f"Run 'ollama pull {model}' or set the model env var for best quality.",
                      file=sys.stderr)
                model = alt
    except Exception:
        pass  # call() surfaces connection failures with a clear message
    parts = [f"TASK:\n{a.task}\n"]
    for f in a.files:
        text = Path(f).read_text(encoding="utf-8", errors="replace")
        if len(text) > MAX_FILE_CHARS:
            print(f"WARN {f} truncated to {MAX_FILE_CHARS} chars; split the task", file=sys.stderr)
            text = text[:MAX_FILE_CHARS]
        parts.append(f"FILE {f}:\n```\n{text}\n```\n")
    if a.write_to:
        parts.append(f"OUTPUT: return the complete new content of {a.write_to} in ONE code block, nothing else.")

    t0 = time.time()
    try:
        out = call(model, system, "\n".join(parts), a.ctx)
    except Exception as e:
        print(f"FAIL {a.role}/{model}: {e}")
        return 1

    OUT_DIR.mkdir(exist_ok=True)
    log = OUT_DIR / f"{time.strftime('%Y%m%d-%H%M%S')}-{a.role}.md"
    log.write_text(out, encoding="utf-8")
    secs = int(time.time() - t0)

    if a.write_to:
        code = extract_code(out).rstrip() + "\n"
        if len(code.strip()) < 20:
            print(f"FAIL empty output; raw: {log}")
            return 1
        Path(a.write_to).parent.mkdir(parents=True, exist_ok=True)
        Path(a.write_to).write_text(code, encoding="utf-8")
        stat = subprocess.run(["git", "diff", "--stat", "--", a.write_to],
                              capture_output=True, text=True).stdout.strip()
        print(f"DONE {a.role}/{model} {secs}s -> {a.write_to} | {stat or 'new/untracked file'} | raw: {log}")
    else:
        lines = out.strip().splitlines()
        print(f"DONE {a.role}/{model} {secs}s, {len(lines)} lines -> {log}")
        for line in lines[:15]:
            print("  " + line[:200])
        if len(lines) > 15:
            print(f"  ... ({len(lines) - 15} more lines in {log})")
    return 0

if __name__ == "__main__":
    sys.exit(main())
