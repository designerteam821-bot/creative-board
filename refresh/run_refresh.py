"""Daily refresh: pull Meta data via Composio (read-only), rebuild the locked dashboard.
Env: COMPOSIO_KEY. Run from repo root. Exits non-zero (leaving the site untouched) on any error."""
import hashlib, io, json, os, re, subprocess, sys, time, zipfile, urllib.request, datetime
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
    thumbs_dir = os.path.join(ROOT, "thumbs")
    KNOWN_PLACEHOLDER_SHA256 = {"24c0e4d10da03ecd77e472a9cef73b1b0599a565016344e042ae95466aeecb87"}
    # Images previously scraped from brand websites; never reuse them.
    SCRAPED_SHA256 = {
        "11a4c783ff6e700f574e5813f58a71bced6a37445a76b5228315764cd1ef0dda",
        "d297017ace39845491cf7a1dfd4a5b6077da6f4d2261cdfb437ba9a7aec39002",
        "e62076e77c760d334444632b8c6e847a4680750a092de1a3b7047970fdca88aa",
    }
    have, scraped = [], []
    for fn in sorted(os.listdir(thumbs_dir)):
        fp = os.path.join(thumbs_dir, fn)
        if not os.path.isfile(fp):
            continue
        digest = hashlib.sha256(open(fp, "rb").read()).hexdigest()
        if digest in KNOWN_PLACEHOLDER_SHA256:
            continue
        if digest in SCRAPED_SHA256:
            scraped.append(fn)
            continue
        have.append(fn)
    text = step(m, "THUMBS", cells.THUMBS.replace("__HAVE__", json.dumps(have)))
    urls = re.findall(r'https://[^\s"\'\\]+', text.split("BUNDLE_URL", 1)[1].replace("\\/", "/"))
    if not urls: sys.exit("No bundle URL; site left unchanged.")
    raw = urllib.request.urlopen(urls[0], timeout=300).read()
    z = zipfile.ZipFile(io.BytesIO(raw))
    data = json.loads(z.read("data.json"))
    total = sum(len(v["creatives"]) for v in data.values())
    if len(data) < 10 or total < 100:
        sys.exit(f"Sanity check failed ({len(data)} brands, {total} creatives); site left unchanged.")
    for fn in scraped:
        os.remove(os.path.join(thumbs_dir, fn))
    for n in z.namelist():
        if n.startswith("thumbs/") and n.endswith(".jpg") and "/" not in n[7:] and ".." not in n:
            open(os.path.join(ROOT, "thumbs", n[7:]), "wb").write(z.read(n))
    open(os.path.join(WORK, "data.js"), "w", encoding="utf-8").write("window.LIVE=" + json.dumps(data, separators=(",", ":")) + ";")
    # Enrich with specific public Meta Ad Library IDs and backfill missing ad thumbnails (fail-soft)
    adlib_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ad_library.mjs")
    if os.path.isfile(adlib_script):
        try:
            r = subprocess.run(["node", adlib_script], cwd=ROOT, timeout=480, check=False)
            if r.returncode != 0:
                print(f"[ad_library] exited with code {r.returncode}; continuing with Meta data")
        except Exception as e:
            print(f"[ad_library] skipped (fail-soft): {e}")
    today = (datetime.datetime.utcnow() + datetime.timedelta(hours=5, minutes=30)).strftime("%-d %b %Y") if os.name != "nt" else datetime.date.today().strftime("%d %b %Y").lstrip("0")
    open(os.path.join(WORK, "pulled.txt"), "w").write(today)
    print("OK", len(data), "brands", total, "creatives, pulled", today)

if __name__ == "__main__":
    main()
