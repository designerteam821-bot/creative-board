"""Daily refresh: pull Meta data via Composio (read-only), rebuild the locked dashboard.
Env: COMPOSIO_KEY. Run from repo root. Exits non-zero (leaving the site untouched) on any error."""
import io, json, os, re, sys, time, zipfile, urllib.request, datetime
sys.path.insert(0, os.path.dirname(__file__))
from mcp_client import MCP
import cells
sys.stdout.reconfigure(errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "refresh", "_work"); os.makedirs(WORK, exist_ok=True)

WRAP = """
import io as _io, contextlib as _cl
_buf = _io.StringIO()
with _cl.redirect_stdout(_buf):
    exec(compile(__CODE__, "<cell>", "exec"), globals())
_lines = [l for l in _buf.getvalue().splitlines() if l.startswith(("STEP_OK", "ERRORS"))]
print("RESULT>>", _lines[-1] if _lines else "NO_RESULT " + _buf.getvalue()[-800:])
"""

def step(m, name, code, tries=2):
    code = WRAP.replace("__CODE__", repr(code))
    for t in range(tries):
        try:
            res, text = m.call("COMPOSIO_REMOTE_WORKBENCH", {"code_to_execute": code, "thought": "Creative Board daily refresh: " + name, "current_step": name})
        except Exception as e:
            text = f"EXC {e}"
        print(f"[{name}] try {t+1}:", text[:1500].replace("\n", " "))
        if "RESULT>> STEP_OK" in text:
            return text
        time.sleep(10)
    sys.exit(f"Step {name} failed; site left unchanged.")

def main():
    key = os.environ["COMPOSIO_KEY"]
    m = MCP(key); m.start()
    step(m, "INSIGHTS", cells.INSIGHTS)
    step(m, "ADS", cells.ADS)
    step(m, "BUILD", cells.BUILD)
    have = sorted(os.listdir(os.path.join(ROOT, "thumbs")))
    text = step(m, "THUMBS", cells.THUMBS.replace("__HAVE__", json.dumps(have)))
    urls = re.findall(r'https://[^\s"\'\\]+', text.split("BUNDLE_URL", 1)[1].replace("\\/", "/"))
    if not urls: sys.exit("No bundle URL; site left unchanged.")
    raw = urllib.request.urlopen(urls[0], timeout=300).read()
    z = zipfile.ZipFile(io.BytesIO(raw))
    data = json.loads(z.read("data.json"))
    total = sum(len(v["creatives"]) for v in data.values())
    if len(data) < 10 or total < 100:
        sys.exit(f"Sanity check failed ({len(data)} brands, {total} creatives); site left unchanged.")
    for n in z.namelist():
        if n.startswith("thumbs/") and n.endswith(".jpg") and "/" not in n[7:] and ".." not in n:
            open(os.path.join(ROOT, "thumbs", n[7:]), "wb").write(z.read(n))
    open(os.path.join(WORK, "data.js"), "w", encoding="utf-8").write("window.LIVE=" + json.dumps(data, separators=(",", ":")) + ";")
    today = (datetime.datetime.utcnow() + datetime.timedelta(hours=5, minutes=30)).strftime("%-d %b %Y") if os.name != "nt" else datetime.date.today().strftime("%d %b %Y").lstrip("0")
    open(os.path.join(WORK, "pulled.txt"), "w").write(today)
    print("OK", len(data), "brands", total, "creatives, pulled", today)

if __name__ == "__main__":
    main()
