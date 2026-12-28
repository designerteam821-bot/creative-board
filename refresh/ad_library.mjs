#!/usr/bin/env node
/**
 * Public Meta Ad Library matcher & thumbnail backfill (zero external deps).
 * Uses system Google Chrome / Chromium via CDP to read public Ad Library pages
 * (no login, no credentials, no paid APIs), matches dashboard creatives to
 * specific ad_archive_id entries using copy + visual verification, keeps match
 * state inside the encrypted data.enc (no plaintext cache committed to git),
 * and backfills missing thumbnails ONLY from verified Ad Library matches of
 * the same ad.
 *
 * Fail-soft: any Chrome/network error logs a warning, still applies recovered
 * matches, and exits 0 so the Meta refresh pipeline never breaks.
 */
import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Parse CLI flags
const args = process.argv.slice(2);
function getArg(name, defVal) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : defVal;
}
const DATA_JS_PATH = getArg("--data-js", path.join(__dirname, "_work", "data.js"));
const DATA_JSON_PATH = getArg("--data-json", "");
const THUMBS_DIR = getArg("--thumbs", path.join(ROOT, "thumbs"));
const ENC_PATH = getArg("--enc", path.join(ROOT, "data.enc"));
const CACHE_PATH = getArg("--cache", ""); // optional external cache file for local testing only
const DUMP_MATCHES_PATH = getArg("--dump-matches", "");
const FORCE = args.includes("--force");
const TIME_BUDGET_MS = Number(getArg("--budget-ms", "300000")) || 300000; // 5 min (< 8 min outer timeout)
const MAX_AGE_MS = 12 * 3600 * 1000; // 12 hours periodic refresh
const CDP_TIMEOUT_MS = 20000;

function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const bin of cands) {
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 5000 });
      return bin;
    } catch {}
  }
  return null;
}

function norm(s) {
  return String(s || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function bodyMatches(cBody, adBody) {
  const cb = norm(cBody);
  const ab = norm(adBody);
  if (!cb || !ab || cb.length < 15) return false;
  if (cb === ab) return true;
  // cells.py truncates body to 220 chars
  if (cb.length >= 180 && ab.startsWith(cb.slice(0, 175))) return true;
  if (cb.length >= 115 && ab.startsWith(cb.slice(0, 110))) return true;
  return false;
}

function creativeBodies(c) {
  const set = new Set();
  if (c.body) set.add(c.body);
  for (const b of (c.alt_bodies || [])) if (b) set.add(b);
  return [...set];
}

function creativeTitles(c) {
  const set = new Set();
  if (c.headline) { const h = norm(c.headline); if (h) set.add(h); }
  for (const t of (c.alt_titles || [])) { const h = norm(t); if (h) set.add(h); }
  return [...set];
}

function adBodies(ad) {
  const set = new Set();
  if (ad.body) set.add(ad.body);
  for (const card of (ad.cards || [])) if (card.body) set.add(card.body);
  return [...set];
}

function adTitles(ad) {
  const set = new Set();
  if (ad.title) set.add(norm(ad.title));
  for (const card of (ad.cards || [])) if (card.title) set.add(norm(card.title));
  return set;
}

function adImageUrls(ad) {
  const out = [];
  for (const u of (ad.imgs || [])) if (u && !out.includes(u)) out.push(u);
  for (const u of (ad.vids || [])) if (u && !out.includes(u)) out.push(u);
  for (const c of (ad.cards || [])) if (c.img && !out.includes(c.img)) out.push(c.img);
  return out;
}

function dateDiffDays(d1, d2) {
  if (!d1 || !d2) return 999;
  const t1 = Date.parse(d1 + "T00:00:00Z");
  const t2 = Date.parse(d2 + "T00:00:00Z");
  if (isNaN(t1) || isNaN(t2)) return 999;
  return Math.abs(t1 - t2) / 86400000;
}

function typeCompatible(cType, fmt) {
  if (!fmt) return true;
  const f = fmt.toUpperCase();
  if (f === "VIDEO") return cType === "Video";
  if (f === "IMAGE") return cType === "Image";
  return true;
}

function isMultiAssetFormat(fmt) {
  const f = String(fmt || "").toUpperCase();
  return f === "DCO" || f === "DPA" || f === "CAROUSEL" || f === "MULTI_IMAGES";
}

function findAdObjects(obj, out = []) {
  if (!obj || typeof obj !== "object") return out;
  if (Array.isArray(obj)) {
    for (const x of obj) findAdObjects(x, out);
    return out;
  }
  if (typeof obj.ad_archive_id === "string" && obj.snapshot) {
    out.push(obj);
    return out;
  }
  for (const v of Object.values(obj)) findAdObjects(v, out);
  return out;
}

function summarizeAd(a) {
  const sn = a.snapshot || {};
  const imgs = (sn.images || []).map(i => i.resized_image_url || i.original_image_url).filter(Boolean);
  const vids = (sn.videos || []).map(v => v.video_preview_image_url).filter(Boolean);
  const cards = (sn.cards || []).map(c => ({
    title: c.title || "",
    body: c.body || "",
    img: c.resized_image_url || c.original_image_url || c.video_preview_image_url || ""
  }));
  const startIso = typeof a.start_date === "number" ? new Date(a.start_date * 1000).toISOString().slice(0, 10) : "";
  return {
    id: a.ad_archive_id,
    active: !!a.is_active,
    start_date: startIso,
    collation_count: a.collation_count || null,
    display_format: sn.display_format || "",
    title: sn.title || "",
    body: sn.body?.text || "",
    imgs,
    vids,
    cards
  };
}

class CDPBrowser {
  constructor(chromeBin) {
    this.chromeBin = chromeBin;
    this.port = 9240 + Math.floor(Math.random() * 400);
    this.proc = null;
    this.ws = null;
    this.seq = 1;
    this.pending = new Map();
    this.gqlQueue = [];
    this.reqUrls = new Map();
  }

  _rejectAllPending(err) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.rej(err);
      this.pending.delete(id);
    }
  }

  async start() {
    this.proc = spawn(this.chromeBin, [
      "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
      "--remote-debugging-port=" + this.port,
      "--window-size=1280,900",
      "--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "about:blank"
    ], { stdio: ["ignore", "pipe", "pipe"], env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !["DASH_PASSWORD", "COMPOSIO_KEY"].includes(k))) });

    const t0 = Date.now();
    let wsUrl = null;
    while (Date.now() - t0 < 15000) {
      try {
        const r = await fetch("http://127.0.0.1:" + this.port + "/json/list", { signal: AbortSignal.timeout(3000) });
        const list = await r.json();
        const page = list.find(t => t.type === "page");
        if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!wsUrl) throw new Error("Chrome CDP did not start in time");

    this.ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("CDP WebSocket open timeout")), 10000);
      this.ws.onopen = () => { clearTimeout(t); res(); };
      this.ws.onerror = (e) => { clearTimeout(t); rej(new Error("CDP WebSocket error")); };
    });
    this.ws.onclose = () => this._rejectAllPending(new Error("CDP WebSocket closed"));
    this.ws.onerror = () => this._rejectAllPending(new Error("CDP WebSocket error"));
    this.ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      } else if (msg.method === "Network.responseReceived") {
        const u = msg.params.response?.url || "";
        if (u.includes("/api/graphql")) this.reqUrls.set(msg.params.requestId, u);
      } else if (msg.method === "Network.loadingFinished") {
        const id = msg.params.requestId;
        if (this.reqUrls.has(id)) {
          this.reqUrls.delete(id);
          this.send("Network.getResponseBody", { requestId: id }, 8000).then(b => {
            if (b?.body && b.body.includes("ad_archive_id")) this.gqlQueue.push(b.body);
          }).catch(() => {});
        }
      }
    };
    await this.send("Page.enable");
    await this.send("Network.enable");
    await this.send("Network.setBlockedURLs", {
      urls: ["*.png", "*.jpg", "*.jpeg", "*.webp", "*.gif", "*.mp4", "*.woff", "*.woff2", "*.ico"]
    });
  }

  send(method, params = {}, timeoutMs = CDP_TIMEOUT_MS) {
    return new Promise((res, rej) => {
      if (!this.ws || this.ws.readyState !== 1) {
        return rej(new Error("CDP WebSocket not open"));
      }
      const id = this.seq++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`CDP timeout (${method}, ${timeoutMs}ms)`));
        }
      }, timeoutMs);
      this.pending.set(id, { res, rej, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        rej(e);
      }
    });
  }

  async _scrapeSingleUrl(url, seen, waitMs = 4200) {
    this.gqlQueue = [];
    this.reqUrls.clear();
    await this.send("Page.navigate", { url }, 20000);
    await new Promise(r => setTimeout(r, waitMs));

    const addRaw = (rawText) => {
      for (const line of rawText.split("\n")) {
        const s = line.trim();
        if (!s || !s.includes("ad_archive_id")) continue;
        try {
          for (const a of findAdObjects(JSON.parse(s))) {
            if (!seen.has(a.ad_archive_id)) seen.set(a.ad_archive_id, summarizeAd(a));
          }
        } catch {}
      }
    };

    const ssrRes = await this.send("Runtime.evaluate", {
      expression: 'JSON.stringify([...document.querySelectorAll("script")].filter(s => s.type === "application/json").map(s => s.textContent).filter(t => t && t.includes("ad_archive_id")))',
      returnByValue: true
    }, 15000);
    try {
      for (const s of JSON.parse(ssrRes.result?.value || "[]")) addRaw(s);
    } catch {}
    while (this.gqlQueue.length) addRaw(this.gqlQueue.shift());
  }

  async scrapePage(pageId, activeOnly = true, deadlineMs = Infinity) {
    const seen = new Map();
    const status = activeOnly ? "active" : "all";
    const base = `https://www.facebook.com/ads/library/?active_status=${status}&ad_type=all&country=ALL&view_all_page_id=${pageId}&search_type=page`;
    await this._scrapeSingleUrl(base + "&media_type=all", seen, 4500);

    // Public Ad Library SSR returns up to 30 ads and rate-limits anonymous GraphQL pagination.
    // When a page hits the ~30-ad cap, fetch complementary SSR filter slices to recover the rest.
    if (seen.size >= 28 && Date.now() < deadlineMs) {
      const slices = [
        base + "&media_type=video",
        base + "&media_type=meme",
        base + "&media_type=all&sort_data[direction]=asc&sort_data[mode]=relevancy_monthly_grouped",
        base + "&media_type=meme&sort_data[direction]=asc&sort_data[mode]=relevancy_monthly_grouped"
      ];
      for (const sliceUrl of slices) {
        if (Date.now() >= deadlineMs) break;
        try {
          await this._scrapeSingleUrl(sliceUrl, seen, 3600);
        } catch (e) {
          console.warn(`[ad_library] Slice warning pid=${pageId}: ${e.message}`);
        }
      }
    }

    return [...seen.values()];
  }

  async prepareCanvasPage() {
    await this.send("Network.setBlockedURLs", { urls: [] });
    await this.send("Page.navigate", { url: "about:blank" });
    await new Promise(r => setTimeout(r, 300));
  }

  async fingerprintDataUrl(dataUrl) {
    const expr = `(async () => {
      const img = new Image();
      img.src = ${JSON.stringify(dataUrl)};
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("img load fail")); });
      const w = img.naturalWidth, h = img.naturalHeight;
      if (w < 20 || h < 20) return null;
      const extract = (sx, sy, sw, sh) => {
        const c16 = document.createElement("canvas"); c16.width = 16; c16.height = 16;
        const x16 = c16.getContext("2d"); x16.drawImage(img, sx, sy, sw, sh, 0, 0, 16, 16);
        const d16 = x16.getImageData(0, 0, 16, 16).data;
        const rgb = [];
        for (let i = 0; i < d16.length; i += 4) rgb.push(d16[i], d16[i+1], d16[i+2]);
        const c9 = document.createElement("canvas"); c9.width = 9; c9.height = 8;
        const x9 = c9.getContext("2d"); x9.drawImage(img, sx, sy, sw, sh, 0, 0, 9, 8);
        const d9 = x9.getImageData(0, 0, 9, 8).data;
        const bits = [];
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            const i1 = (y * 9 + x) * 4, i2 = (y * 9 + x + 1) * 4;
            const g1 = 0.299*d9[i1] + 0.587*d9[i1+1] + 0.114*d9[i1+2];
            const g2 = 0.299*d9[i2] + 0.587*d9[i2+1] + 0.114*d9[i2+2];
            bits.push(g1 > g2 ? 1 : 0);
          }
        }
        return { rgb, bits };
      };
      const full = extract(0, 0, w, h);
      const sq = Math.min(w, h);
      const center = extract(Math.floor((w - sq) / 2), Math.floor((h - sq) / 2), sq, sq);
      return JSON.stringify({ w, h, full, center });
    })()`;
    const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, 15000);
    if (!r?.result?.value) return null;
    try { return JSON.parse(r.result.value); } catch { return null; }
  }

  async resizeToJpegBase64(dataUrl, maxDim = 520, minDim = 120) {
    const expr = `(async () => {
      const img = new Image();
      img.src = ${JSON.stringify(dataUrl)};
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("img load fail")); });
      const w = img.naturalWidth, h = img.naturalHeight;
      if (Math.min(w, h) < ${minDim}) return null;
      const scale = Math.min(1, ${maxDim} / Math.max(w, h));
      const nw = Math.max(1, Math.round(w * scale)), nh = Math.max(1, Math.round(h * scale));
      const c = document.createElement("canvas"); c.width = nw; c.height = nh;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, nw, nh);
      ctx.drawImage(img, 0, 0, nw, nh);
      const px = ctx.getImageData(0, 0, nw, nh).data;
      let sum = 0, sum2 = 0, n = 0;
      for (let i = 0; i < px.length; i += 16) {
        const g = 0.299*px[i] + 0.587*px[i+1] + 0.114*px[i+2];
        sum += g; sum2 += g*g; n++;
      }
      const mean = sum / n;
      const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      if (std < 9.0) return null;
      const out = c.toDataURL("image/jpeg", 0.82);
      return JSON.stringify({ w: nw, h: nh, b64: out.split(",")[1] });
    })()`;
    const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, 15000);
    if (!r?.result?.value) return null;
    try { return JSON.parse(r.result.value); } catch { return null; }
  }

  close() {
    this._rejectAllPending(new Error("CDP browser closing"));
    try { this.ws?.close(); } catch {}
    try { this.proc?.kill("SIGKILL"); } catch {}
  }
}

function cmpSingleFp(fp1, fp2) {
  if (!fp1 || !fp2) return 0;
  const a = fp1.rgb, b = fp2.rgb;
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const da = a[i] - ma, db = b[i] - mb;
    dot += da * db; na += da * da; nb += db * db;
  }
  const rgbSim = (na > 0 && nb > 0) ? Math.max(0, dot / Math.sqrt(na * nb)) : 0;
  let same = 0;
  for (let i = 0; i < fp1.bits.length; i++) if (fp1.bits[i] === fp2.bits[i]) same++;
  const dhashSim = same / fp1.bits.length;
  return 0.65 * rgbSim + 0.35 * dhashSim;
}

function compareFingerprints(fpA, fpB) {
  if (!fpA || !fpB) return 0;
  let best = cmpSingleFp(fpA.full, fpB.full);
  if (fpA.center && fpB.center) best = Math.max(best, cmpSingleFp(fpA.center, fpB.center));
  if (fpA.center && fpB.full) best = Math.max(best, cmpSingleFp(fpA.center, fpB.full));
  if (fpA.full && fpB.center) best = Math.max(best, cmpSingleFp(fpA.full, fpB.center));
  return best;
}

async function fetchImageAsDataUrl(url) {
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) return null;
    const ct = (r.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
    if (!ct.startsWith("image/")) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) return null;
    return `data:${ct};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

function loadData() {
  if (DATA_JSON_PATH) {
    return { mode: "json", data: JSON.parse(fs.readFileSync(DATA_JSON_PATH, "utf8")) };
  }
  const raw = fs.readFileSync(DATA_JS_PATH, "utf8").trim();
  const jsonStr = raw.replace(/^window\.LIVE\s*=\s*/, "").replace(/;\s*$/, "");
  return { mode: "js", data: JSON.parse(jsonStr) };
}

function saveData(mode, data) {
  if (mode === "json") {
    fs.writeFileSync(DATA_JSON_PATH, JSON.stringify(data));
  } else {
    const tmp = DATA_JS_PATH + ".tmp";
    fs.writeFileSync(tmp, "window.LIVE=" + JSON.stringify(data) + ";");
    fs.renameSync(tmp, DATA_JS_PATH);
  }
}

function decryptPreviousDataEnc() {
  const pw = (process.env.DASH_PASSWORD || "").trim();
  if (!pw || !ENC_PATH || !fs.existsSync(ENC_PATH)) return null;
  try {
    const e = JSON.parse(fs.readFileSync(ENC_PATH, "utf8"));
    const buf = Buffer.from(e.c, "base64");
    if (buf.length < 17) return null;
    const key = crypto.pbkdf2Sync(pw, Buffer.from(e.s, "base64"), 250000, 32, "sha256");
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(e.i, "base64"));
    d.setAuthTag(buf.subarray(buf.length - 16));
    const plain = Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]).toString("utf8").trim();
    const jsonStr = plain.replace(/^window\.LIVE\s*=\s*/, "").replace(/;\s*$/, "");
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

function loadState() {
  const state = { pages: {}, matches: {}, sharedIds: new Set() };
  // 1. Recover from encrypted data.enc if DASH_PASSWORD is set
  const prevData = decryptPreviousDataEnc();
  if (prevData && typeof prevData === "object") {
    for (const [b, v] of Object.entries(prevData)) {
      if (!v || typeof v !== "object") continue;
      if (v._adlib && typeof v._adlib === "object") {
        for (const id of (v._adlib._shared_ids || [])) {
          if (/^\d{5,25}$/.test(String(id))) state.sharedIds.add(String(id));
        }
        for (const [pid, meta] of Object.entries(v._adlib)) {
          if (/^\d{5,25}$/.test(pid) && meta && meta.scraped_at && (meta.ad_count || 0) > 0) {
            state.pages[pid] = meta;
          }
        }
      }
      for (const c of (v.creatives || [])) {
        if (c && c.key && /^\d{5,25}$/.test(String(c.lib_id || ""))) {
          state.matches[b + "|" + c.key] = {
            id: String(c.lib_id),
            thumb_file: c.thumb ? path.basename(c.thumb) : "",
            confirmed_visual: true,
            from_enc: true
          };
        }
      }
    }
  }
  // 2. Optional external cache file (only when explicitly passed via --cache)
  if (CACHE_PATH && fs.existsSync(CACHE_PATH)) {
    try {
      const c = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
      if (c && typeof c === "object") {
        for (const [pid, meta] of Object.entries(c.pages || {})) {
          if (meta && meta.scraped_at && (meta.ad_count || 0) > 0) state.pages[pid] = meta;
        }
        for (const [k, rec] of Object.entries(c.matches || {})) {
          if (rec && /^\d{5,25}$/.test(String(rec.id || ""))) state.matches[k] = rec;
        }
      }
    } catch (e) {
      console.warn("[ad_library] Cache read warning:", e.message);
    }
  }
  return state;
}

function applyState(data, state, scrapedByPid = null) {
  let applied = 0;
  let droppedStale = 0;

  // Build set of live scraped Ad Library IDs per pid (only for pids scraped successfully this run)
  const liveIdsByPid = new Map();
  if (scrapedByPid) {
    for (const [pid, ads] of scrapedByPid.entries()) {
      if (ads && ads.length > 0) {
        liveIdsByPid.set(pid, new Map(ads.map(a => [a.id, a])));
      }
    }
  }

  for (const [b, v] of Object.entries(data)) {
    // Store per-page scrape metadata inside brand._adlib (encrypted inside data.enc; ignored by template.html)
    const brandPids = new Set();
    if (v.page_id && /^\d{5,25}$/.test(v.page_id)) brandPids.add(v.page_id);
    for (const c of (v.creatives || [])) {
      if (c.pid && /^\d{5,25}$/.test(c.pid)) brandPids.add(c.pid);
    }
    const adlibMeta = {};
    for (const pid of brandPids) {
      if (state.pages[pid] && (state.pages[pid].ad_count || 0) > 0) {
        adlibMeta[pid] = state.pages[pid];
      }
    }

    // Collision check across all matches for this brand (including recovered matches)
    const idClaims = new Map();
    for (const c of (v.creatives || [])) {
      const ck = b + "|" + c.key;
      const rec = state.matches[ck];
      if (!rec || !/^\d{5,25}$/.test(String(rec.id || ""))) continue;
      const id = String(rec.id);
      if (!idClaims.has(id)) idClaims.set(id, []);
      idClaims.get(id).push({ c, ck, rec });
    }
    const blockedKeys = new Set();
    for (const [id, list] of idClaims.entries()) {
      if (list.length <= 1) continue;
      const pid = list[0].c.pid || v.page_id || "";
      const adObj = liveIdsByPid.get(pid)?.get(id);
      const isMulti = adObj
        ? (isMultiAssetFormat(adObj.display_format) || (adObj.cards || []).length > 1)
        : (state.sharedIds.has(id) || list.every(x => x.rec.is_multi));
      if (isMulti) {
        state.sharedIds.add(id);
      } else {
        // Only allow multiple creatives to share a single-asset Ad Library ID if all of them
        // were visually confirmed this run (e.g. duplicate creative IDs using the exact same asset).
        const freshVis = list.filter(x => x.rec.fresh_visual);
        if (freshVis.length === list.length) {
          state.sharedIds.add(id);
        } else if (freshVis.length > 0 && freshVis.length < list.length) {
          for (const x of list) if (!x.rec.fresh_visual) blockedKeys.add(x.ck);
        } else if (freshVis.length === 0 && !state.sharedIds.has(id)) {
          // Stale collision from prior run: drop all ambiguous claims
          for (const x of list) blockedKeys.add(x.ck);
        }
      }
    }

    // Save verified shared IDs for this brand so warm cache recovery preserves multi-asset/DCO matches
    const brandShared = [...idClaims.keys()].filter(id => idClaims.get(id).length > 1 && state.sharedIds.has(id)).sort();
    if (brandShared.length) adlibMeta._shared_ids = brandShared;
    if (Object.keys(adlibMeta).length) v._adlib = adlibMeta;
    else delete v._adlib;

    for (const c of (v.creatives || [])) {
      const ck = b + "|" + c.key;
      const rec = state.matches[ck];
      if (!rec || !/^\d{5,25}$/.test(String(rec.id || "")) || blockedKeys.has(ck)) {
        delete c.lib_id;
        continue;
      }
      const pid = c.pid || v.page_id || "";
      const liveMap = liveIdsByPid.get(pid);
      // Drop stale link if creative is no longer active and its Ad Library entry is gone
      if (!c.active) {
        if (liveMap) {
          if (!liveMap.has(String(rec.id))) {
            delete c.lib_id;
            delete state.matches[ck];
            droppedStale++;
            continue;
          }
        } else if (!rec.fresh_confirmed) {
          // Inactive creative outside EU disappears from public Ad Library
          delete c.lib_id;
          delete state.matches[ck];
          droppedStale++;
          continue;
        }
      }
      c.lib_id = String(rec.id);
      applied++;
      if (!c.thumb && rec.thumb_file && fs.existsSync(path.join(THUMBS_DIR, rec.thumb_file))) {
        c.thumb = "thumbs/" + rec.thumb_file;
      }
    }
  }
  return { applied, droppedStale };
}

async function main() {
  const t0 = Date.now();
  const deadlineMs = t0 + TIME_BUDGET_MS;
  const { mode, data } = loadData();
  const state = loadState();
  const now = Date.now();

  // Apply recovered/cached matches and persist IMMEDIATELY before launching Chrome,
  // so even if killed by an outer timeout, previously known matches remain applied.
  const pre = applyState(data, state, null);
  saveData(mode, data);

  // Determine which page_ids need scraping
  const pidsToScrape = new Map();
  for (const [b, v] of Object.entries(data)) {
    for (const c of (v.creatives || [])) {
      if (c.key.startsWith("a")) continue;
      const pid = c.pid || v.page_id || "";
      if (!/^\d{5,25}$/.test(pid)) continue;
      if (!pidsToScrape.has(pid)) {
        pidsToScrape.set(pid, { brands: new Set(), hasActive: false, activeKeys: [], needsScrape: false, reason: "" });
      }
      const info = pidsToScrape.get(pid);
      info.brands.add(b);
      if (c.active) {
        info.hasActive = true;
        const ck = b + "|" + c.key;
        info.activeKeys.push(ck);
        const rec = state.matches[ck];
        const prevKeys = new Set((state.pages[pid] && state.pages[pid].active_keys) || []);
        if (!rec && !prevKeys.has(ck)) { info.needsScrape = true; info.reason = "new_active"; }
        else if (!c.thumb && !prevKeys.has(ck)) { info.needsScrape = true; info.reason = "missing_thumb"; }
      }
    }
  }

  for (const [pid, info] of pidsToScrape.entries()) {
    if (!info.hasActive && !FORCE) continue;
    const pRec = state.pages[pid];
    const validPrev = pRec && pRec.scraped_at && (pRec.ad_count || 0) > 0;
    const age = validPrev ? (now - Date.parse(pRec.scraped_at)) : Infinity;
    if (FORCE || !validPrev || age > MAX_AGE_MS) {
      info.needsScrape = true;
      if (!info.reason) info.reason = FORCE ? "force" : (!validPrev ? "never_scraped" : "stale_12h");
    }
  }

  const activeTargets = [...pidsToScrape.entries()].filter(([, info]) => info.needsScrape && info.hasActive);
  if (!activeTargets.length) {
    console.log(`[ad_library] Cache warm: applied ${pre.applied} matches (dropped ${pre.droppedStale} stale) in ${((Date.now() - t0) / 1000).toFixed(1)}s (0 pages scraped)`);
    return;
  }

  const chromeBin = findChrome();
  if (!chromeBin) {
    console.warn(`[ad_library] Chrome/Chromium not found; kept ${pre.applied} recovered matches (fail-soft).`);
    return;
  }

  const browser = new CDPBrowser(chromeBin);
  const scrapedByPid = new Map();
  const prevPages = new Map();
  const restorePages = () => {
    for (const [pid, prev] of prevPages) {
      if (prev) state.pages[pid] = prev; else delete state.pages[pid];
    }
  };
  const matchDebug = [];

  try {
    await browser.start();

    // 1. Scrape needed pages (active_status=active) within internal time budget
    // Reserve at least 60s of the budget for visual matching
    const scrapeDeadline = Math.max(t0 + 30000, deadlineMs - 60000);
    for (const [pid, info] of activeTargets) {
      if (Date.now() >= scrapeDeadline) {
        console.warn(`[ad_library] Time budget reached during scraping; proceeding to match ${scrapedByPid.size}/${activeTargets.length} pages.`);
        break;
      }
      const pt0 = Date.now();
      try {
        const ads = await browser.scrapePage(pid, true, scrapeDeadline);
        if (ads.length === 0) {
          // Treat 0-ad scrape as a failure: do not record as a successful scrape for 12h
          console.warn(`[ad_library] Scraped ${[...info.brands].join(",")} (pid=${pid}): 0 ads returned (treating as failure; not caching)`);
          continue;
        }
        scrapedByPid.set(pid, ads);
        prevPages.set(pid, state.pages[pid]);
        state.pages[pid] = {
          scraped_at: new Date().toISOString(),
          ad_count: ads.length,
          active_keys: [...new Set(info.activeKeys)].sort()
        };
        console.log(`[ad_library] Scraped ${[...info.brands].join(",")} (pid=${pid}, ${info.reason}): ${ads.length} active ads in ${((Date.now() - pt0) / 1000).toFixed(1)}s`);
      } catch (e) {
        console.warn(`[ad_library] Failed scraping pid=${pid}: ${e.message}`);
      }
    }

    if (scrapedByPid.size === 0) {
      console.warn(`[ad_library] No pages scraped successfully; keeping ${pre.applied} recovered matches.`);
      return;
    }

    // 2. Visual + copy matching across ALL candidate images/cards
    await browser.prepareCanvasPage();
    const fpCache = new Map();
    const getLocalFp = async (thumbRel) => {
      if (!thumbRel) return null;
      const full = path.join(THUMBS_DIR, path.basename(thumbRel));
      if (!fs.existsSync(full)) return null;
      if (fpCache.has(full)) return fpCache.get(full);
      const b64 = fs.readFileSync(full).toString("base64");
      const fp = await browser.fingerprintDataUrl("data:image/jpeg;base64," + b64);
      fpCache.set(full, fp);
      return fp;
    };
    const remoteDataUrlCache = new Map();
    const prefetchRemoteUrls = async (urls) => {
      const todo = [...new Set(urls.filter(u => u && !remoteDataUrlCache.has(u) && !fpCache.has(u)))];
      const CONC = 8;
      for (let i = 0; i < todo.length; i += CONC) {
        if (Date.now() >= deadlineMs) break;
        const chunk = todo.slice(i, i + CONC);
        const res = await Promise.all(chunk.map(u => fetchImageAsDataUrl(u)));
        for (let j = 0; j < chunk.length; j++) remoteDataUrlCache.set(chunk[j], res[j]);
      }
    };
    const getRemoteFp = async (url) => {
      if (!url) return null;
      if (fpCache.has(url)) return fpCache.get(url);
      const dUrl = remoteDataUrlCache.has(url) ? remoteDataUrlCache.get(url) : await fetchImageAsDataUrl(url);
      const fp = dUrl ? await browser.fingerprintDataUrl(dUrl) : null;
      fpCache.set(url, fp);
      return fp;
    };

    // Prefetch ALL candidate ad image/video/card URLs across scraped pages in parallel
    const allPrefetchUrls = [];
    for (const ads of scrapedByPid.values()) {
      for (const ad of ads) {
        for (const u of adImageUrls(ad)) allPrefetchUrls.push(u);
      }
    }
    await prefetchRemoteUrls(allPrefetchUrls);

    let newMatches = 0, visualResolved = 0, thumbsBackfilled = 0;

    for (const [b, v] of Object.entries(data)) {
      if (Date.now() >= deadlineMs) {
        console.warn("[ad_library] Time budget reached during matching; saving progress.");
        break;
      }
      const claimedSingleIds = new Set();

      // Sort creatives: active first, then by key for deterministic tie-breaking
      const creatives = [...(v.creatives || [])].sort((a, z) => (z.active ? 1 : 0) - (a.active ? 1 : 0));

      for (const c of creatives) {
        if (Date.now() >= deadlineMs) break;
        if (c.key.startsWith("a")) continue;
        const pid = c.pid || v.page_id || "";
        const pool = scrapedByPid.get(pid);
        if (!pool || !pool.length) continue;

        const cacheKey = b + "|" + c.key;
        const cBodies = creativeBodies(c);
        const cTitles = creativeTitles(c);
        const localFp = await getLocalFp(c.thumb);

        // Candidate selection by any creative body (including alt_bodies from asset_feed_spec)
        let cands = [];
        if (cBodies.length) {
          cands = pool.filter(ad => {
            const abs = adBodies(ad);
            return cBodies.some(cb => abs.some(ab => bodyMatches(cb, ab)));
          });
        }
        // Fallback to long unique headline if body is empty/short
        const longTitles = cTitles.filter(t => t.length >= 18 && !t.includes("{{"));
        if (!cands.length && (!cBodies.length || cBodies.every(x => norm(x).length < 15)) && longTitles.length) {
          cands = pool.filter(ad => {
            const ats = adTitles(ad);
            return longTitles.some(t => ats.has(t));
          });
        }

        // Filter out strictly incompatible media formats
        cands = cands.filter(ad => typeCompatible(c.type, ad.display_format));

        let chosen = null;
        let chosenUrl = "";
        let chosenSim = 0;
        let method = "";
        let visualConfirmed = false;

        if (localFp) {
          // STRICT RULE: whenever creative has a usable local thumbnail, REQUIRE visual agreement
          // against at least one of the candidate's images/videos/cards (check ALL cards).
          const scorePool = async (poolToScore) => {
            const scored = [];
            for (const ad of poolToScore) {
              const urls = adImageUrls(ad);
              let bestSim = 0, bestUrl = "", bestFp = null;
              for (const u of urls) {
                const rfp = await getRemoteFp(u);
                if (!rfp) continue;
                const sim = compareFingerprints(localFp, rfp);
                if (sim > bestSim) { bestSim = sim; bestUrl = u; bestFp = rfp; }
              }
              if (bestSim > 0) scored.push({ ad, sim: bestSim, url: bestUrl, fp: bestFp });
            }
            scored.sort((x, y) => y.sim - x.sim);
            return scored;
          };

          const pickFromScored = (scored, minSim, minMargin, labelPrefix) => {
            if (!scored.length) return null;
            const top = scored[0], second = scored[1];
            if (top.sim < minSim) return null;

            // Unambiguous visual winner
            if (!second || (top.sim - second.sim) >= minMargin) {
              return { ...top, method: `${labelPrefix}(${top.sim.toFixed(2)})` };
            }

            // Identical-asset tie (e.g. same video/image running in multiple ad sets or DCO ads):
            // Only allow if top.sim >= 0.90 AND all near-tied candidates are visually identical assets.
            if (top.sim >= 0.90) {
              const topTier = scored.filter(s => (top.sim - s.sim) < minMargin && s.sim >= 0.90);
              const allIdenticalAsset = topTier.every(s => compareFingerprints(top.fp, s.fp) >= 0.92);
              if (allIdenticalAsset) {
                // Tie-break deterministically:
                // 1) headline match, 2) unclaimed Ad Library ID, 3) closest start_date to created, 4) active
                topTier.sort((a, z) => {
                  const aTitle = cTitles.some(t => adTitles(a.ad).has(t)) ? 1 : 0;
                  const zTitle = cTitles.some(t => adTitles(z.ad).has(t)) ? 1 : 0;
                  if (aTitle !== zTitle) return zTitle - aTitle;
                  const aUsed = claimedSingleIds.has(a.ad.id) ? 1 : 0;
                  const zUsed = claimedSingleIds.has(z.ad.id) ? 1 : 0;
                  if (aUsed !== zUsed) return aUsed - zUsed;
                  const aDays = dateDiffDays(c.created, a.ad.start_date);
                  const zDays = dateDiffDays(c.created, z.ad.start_date);
                  if (aDays !== zDays) return aDays - zDays;
                  return (z.ad.active ? 1 : 0) - (a.ad.active ? 1 : 0);
                });
                const pick = topTier[0];
                return { ...pick, method: `${labelPrefix}+tie(${pick.sim.toFixed(2)})` };
              }
            }
            return null;
          };

          if (cands.length) {
            const scored = await scorePool(cands);
            const picked = pickFromScored(scored, 0.84, 0.05, "copy+visual");
            if (picked) {
              chosen = picked.ad;
              chosenUrl = picked.url;
              chosenSim = picked.sim;
              method = picked.method;
              visualConfirmed = true;
              visualResolved++;
            }
          }

          // If copy didn't match (e.g. DCO creative with multiple asset_feed_spec bodies where Ad Library
          // displays a different text variant), allow an ultra-high visual-only match (>= 0.94) on the same page.
          if (!chosen && c.active) {
            const compatPool = pool.filter(ad => typeCompatible(c.type, ad.display_format));
            const scored = await scorePool(compatPool);
            const picked = pickFromScored(scored, 0.94, 0.07, "visual-exact");
            if (picked) {
              chosen = picked.ad;
              chosenUrl = picked.url;
              chosenSim = picked.sim;
              method = picked.method;
              visualConfirmed = true;
              visualResolved++;
            }
          }
        } else {
          // NO usable local thumbnail (e.g. Soto catalog ad):
          // Accept copy-only ONLY when it uniquely identifies one ad.
          if (cands.length > 1 && cTitles.length) {
            const cleanT = cTitles.filter(t => !t.includes("{{"));
            if (cleanT.length) {
              const byTitle = cands.filter(ad => {
                const ats = adTitles(ad);
                return cleanT.some(t => ats.has(t));
              });
              if (byTitle.length) cands = byTitle;
            }
          }
          if (cands.length > 1 && c.active) {
            const byAct = cands.filter(ad => ad.active);
            if (byAct.length) cands = byAct;
          }
          if (cands.length === 1 && (c.active || !cands[0].active)) {
            chosen = cands[0];
            chosenUrl = adImageUrls(chosen)[0] || "";
            method = "copy-unique-nothumb";
          }
        }

        if (chosen) {
          // Conservative guard: an inactive creative should only match an active Ad Library entry if visually confirmed
          if (!c.active && chosen.active && !visualConfirmed) {
            chosen = null;
          }
        }

        if (chosen) {
          const isMulti = isMultiAssetFormat(chosen.display_format) || (chosen.cards || []).length > 1;
          if (!isMulti) claimedSingleIds.add(chosen.id);
          const prev = state.matches[cacheKey];
          const rec = {
            id: chosen.id,
            matched_at: new Date().toISOString(),
            method,
            is_multi: isMulti,
            fresh_visual: visualConfirmed,
            fresh_confirmed: true,
            thumb_file: prev?.thumb_file || ""
          };

          // Backfill thumbnail if creative has no valid thumbnail on disk
          if (!c.thumb) {
            const fn = b + "_" + crypto.createHash("md5").update(c.key).digest("hex").slice(0, 10) + ".jpg";
            const outPath = path.join(THUMBS_DIR, fn);
            fs.mkdirSync(THUMBS_DIR, { recursive: true });
            for (const u of adImageUrls(chosen)) {
              const dUrl = remoteDataUrlCache.get(u) || await fetchImageAsDataUrl(u);
              if (!dUrl) continue;
              const resized = await browser.resizeToJpegBase64(dUrl, 520, 120);
              if (resized?.b64) {
                fs.writeFileSync(outPath, Buffer.from(resized.b64, "base64"));
                c.thumb = "thumbs/" + fn;
                rec.thumb_file = fn;
                chosenUrl = u;
                thumbsBackfilled++;
                console.log(`[ad_library] Backfilled thumb for ${b}|${c.key} from Ad Library ${chosen.id} -> ${fn} (${resized.w}x${resized.h})`);
                break;
              }
            }
          }

          if (!prev || prev.id !== rec.id) newMatches++;
          state.matches[cacheKey] = rec;
          matchDebug.push({
            brand: b,
            key: c.key,
            active: !!c.active,
            type: c.type,
            thumb: c.thumb || "",
            lib_id: chosen.id,
            display_format: chosen.display_format,
            method,
            sim: chosenSim,
            ad_img_url: chosenUrl
          });
        } else if (state.matches[cacheKey]) {
          // Keep a previously confirmed link if that same Ad Library entry is still live
          // (catalog ads rotate their images, and a single image fetch can fail).
          const prevId = String(state.matches[cacheKey].id);
          if (!pool.some(ad => ad.id === prevId)) delete state.matches[cacheKey];
        }
      }
    }

    if (CACHE_PATH) {
      fs.writeFileSync(CACHE_PATH, JSON.stringify({ version: 2, pages: state.pages, matches: state.matches }, null, 2) + "\n");
    }
    if (DUMP_MATCHES_PATH) {
      fs.writeFileSync(DUMP_MATCHES_PATH, JSON.stringify(matchDebug, null, 2) + "\n");
    }

    if (Date.now() >= deadlineMs) restorePages();
    const fin = applyState(data, state, scrapedByPid);
    saveData(mode, data);
    console.log(`[ad_library] Done in ${((Date.now() - t0) / 1000).toFixed(1)}s: applied=${fin.applied} new=${newMatches} visualResolved=${visualResolved} thumbsBackfilled=${thumbsBackfilled} droppedStale=${fin.droppedStale}`);
  } catch (e) {
    console.warn("[ad_library] Fail-soft error:", e.message);
    restorePages();
    const fin = applyState(data, state, scrapedByPid.size ? scrapedByPid : null);
    saveData(mode, data);
    console.log(`[ad_library] Applied ${fin.applied} matches after error.`);
  } finally {
    browser.close();
  }
}

main().catch(e => {
  console.warn("[ad_library] Unexpected error (fail-soft):", e.message);
  process.exit(0);
});
