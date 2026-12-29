# Python cells run inside the Composio remote workbench (read-only Meta GETs only).
COMMON = r'''
import json, os, time, collections, hashlib, zipfile, requests
from concurrent.futures import ThreadPoolExecutor
W="/mnt/files/cpd"; os.makedirs(W,exist_ok=True)
ACCTS={"pcs":"act_875118592237179","lifebridge":"act_317585070641417","hopes":"act_1241836840200118","scalingcraft":"act_829199903235456","coral":"act_444305749503636","i4i":"act_2316531299183341","lcuc":"act_944944004613222","nmpcg":"act_2064692070820041","stealth":"act_1278071210742819","postpixel":"act_1167240022032644","essential":"act_1233040253825416","apex":"act_2383094255431738","cura":"act_2519809968469010","soto":"act_1633792225119801"}
'''

INSIGHTS = COMMON + r'''
F="ad_id,ad_name,adset_name,campaign_name,objective,optimization_goal,spend,impressions,clicks,inline_link_clicks,actions,action_values"
def pull(acct, extra):
    out=[]; q={"level":"ad","fields":F,"limit":"500","filtering":json.dumps([{"field":"spend","operator":"GREATER_THAN","value":0}])}; q.update(extra)
    after=None
    for _ in range(20):
        if after: q["after"]=after
        r,e=proxy_execute("GET",f"/{acct}/insights","metaads",query_params=q)
        if e or not isinstance(r,dict): return out,str(e)[:300]
        if "error" in r: return out,json.dumps(r["error"])[:300]
        out+=r.get("data",[])
        after=r.get("paging",{}).get("cursors",{}).get("after") if r.get("paging",{}).get("next") else None
        if not after: break
    return out,None
def job(k):
    a=ACCTS[k]; res={}
    for name,ex in [("d7",{"date_preset":"last_7d"}),("d30",{"date_preset":"last_30d"}),("d90",{"date_preset":"last_90d"}),("wk",{"date_preset":"last_90d","time_increment":"7"}),("d1",{"date_preset":"yesterday"})]:
        res[name]=pull(a,ex)
    return k,res
with ThreadPoolExecutor(10) as ex: R=dict(ex.map(job,ACCTS))
json.dump(R,open(W+"/insights.json","w"))
errs={k:{n:x[1] for n,x in v.items() if x[1] and n!="d1"} for k,v in R.items()}  # a failed yesterday pull never blocks the refresh; errs={k:v for k,v in errs.items() if v}
print("ERRORS" if errs else "STEP_OK", json.dumps(errs)[:1500], sum(len(v["d90"][0]) for v in R.values()))
'''

ADS = COMMON + r'''
R=json.load(open(W+"/insights.json"))
CF="creative.thumbnail_width(600).thumbnail_height(600){id,name,title,body,video_id,image_hash,image_url,thumbnail_url,object_type,actor_id,effective_object_story_id,product_set_id,object_story_spec,asset_feed_spec{videos,images,bodies,titles,promotional_metadata}}"
CF_MIN="creative.thumbnail_width(600).thumbnail_height(600){id,name,title,body,video_id,image_hash,image_url,thumbnail_url,object_type,asset_feed_spec{videos,images}}"
tasks=[]
for k,a in ACCTS.items():
    ids=sorted({r["ad_id"] for r in R[k]["d90"][0]})
    for i in range(0,len(ids),50): tasks.append((k,a,ids[i:i+50]))
def run(t):
    k,a,ch=t
    q={"fields":"id,name,effective_status,created_time,preview_shareable_link,"+CF,"limit":"100","filtering":json.dumps([{"field":"id","operator":"IN","value":ch}])}
    for attempt in range(3):
        r,e=proxy_execute("GET",f"/{a}/ads","metaads",query_params=q)
        if isinstance(r,dict) and "data" in r: return k,r["data"],None
        time.sleep(2)
    q["fields"]="id,name,effective_status,created_time,preview_shareable_link,"+CF_MIN
    r,e=proxy_execute("GET",f"/{a}/ads","metaads",query_params=q)
    if isinstance(r,dict) and "data" in r: return k,r["data"],None
    return k,[],str(e or r)[:200]
with ThreadPoolExecutor(10) as ex: out=list(ex.map(run,tasks))
ADS={}; errs=[]
for k,d,e in out:
    if e: errs.append((k,e))
    for x in d: x["_brand"]=k; ADS[x["id"]]=x
json.dump(ADS,open(W+"/ads.json","w"))
print("ERRORS" if errs else "STEP_OK", len(ADS), "of", sum(len(t[2]) for t in tasks), json.dumps(errs)[:800])
'''

BUILD = COMMON + r'''
ADS=json.load(open(W+"/ads.json")); R=json.load(open(W+"/insights.json"))
RES={"pcs":(["lead"],"Leads"),"lifebridge":(["offsite_conversion.fb_pixel_complete_registration"],"Sign-ups"),"hopes":(["lead"],"Leads"),
"scalingcraft":(["lead","offsite_conversion.fb_pixel_complete_registration"],"Leads"),"coral":(["link_click"],"Link clicks"),
"i4i":(["offsite_conversion.fb_pixel_complete_registration"],"Leads"),"lcuc":(["offsite_conversion.fb_pixel_custom"],"Leads"),
"nmpcg":(["offsite_conversion.fb_pixel_custom"],"Leads"),"stealth":(["offsite_conversion.fb_pixel_purchase"],"Purchases"),
"postpixel":(["offsite_conversion.fb_pixel_custom","offsite_conversion.fb_pixel_complete_registration"],"Trial sign-ups"),
"essential":(["offsite_conversion.fb_pixel_purchase"],"Purchases"),"apex":(["lead"],"Leads"),
"cura":(["offsite_conversion.fb_pixel_custom","lead"],"Leads"),"soto":(["offsite_conversion.fb_pixel_purchase"],"Purchases")}
def acts(r,keys,field="actions"):
    return sum(float(a["value"]) for a in (r.get(field) or []) if a["action_type"] in keys)
def ckey(ad):
    c=ad.get("creative",{}) or {}
    if c.get("video_id"): return "v"+c["video_id"]
    if c.get("image_hash"): return "i"+c["image_hash"]
    afs=c.get("asset_feed_spec") or {}
    if afs.get("videos"): return "v"+str(afs["videos"][0].get("video_id"))
    if afs.get("images"): return "i"+str(afs["images"][0].get("hash"))
    return "c"+str(c.get("id"))
def pick_thumb(c,k):
    oss=c.get("object_story_spec") or {}
    ld=oss.get("link_data") or {}
    vd=oss.get("video_data") or {}
    if k.startswith("i") and c.get("image_url"): return c["image_url"]
    if c.get("thumbnail_url"): return c["thumbnail_url"]
    if ld.get("picture"): return ld["picture"]
    if vd.get("image_url"): return vd["image_url"]
    for ch in (ld.get("child_attachments") or []):
        if ch.get("picture"): return ch["picture"]
    afs=c.get("asset_feed_spec") or {}
    for im in (afs.get("images") or []):
        if im.get("url"): return im["url"]
    for v in (afs.get("videos") or []):
        if v.get("thumbnail_url"): return v["thumbnail_url"]
    return c.get("image_url") or ""
def pick_page_id(c):
    oss=c.get("object_story_spec") or {}
    eos=str(c.get("effective_object_story_id") or "")
    eos_pid=eos.split("_",1)[0] if "_" in eos else ""
    for cand in (c.get("actor_id"), oss.get("page_id"), eos_pid):
        s=str(cand or "").strip()
        if s.isdigit() and 5<=len(s)<=25: return s
    return ""
OUT={}
D1_DATES={}
for b,(keys,label) in RES.items():
    G={}
    # "d1" = yesterday (last full day). Only added when the yesterday pull succeeded for this brand,
    # so a failed pull leaves the data in the old shape and the dashboard hides the Yesterday view.
    d1r=R[b].get("d1")
    has_d1=isinstance(d1r,(list,tuple)) and len(d1r)==2 and not d1r[1] and isinstance(d1r[0],list)
    PERS=["d7","d30","d90"]+(["d1"] if has_d1 else [])
    for per in PERS:
        for r in R[b][per][0]:
            ad=ADS.get(r["ad_id"],{}); k=ckey(ad) if ad else "a"+r["ad_id"]
            g=G.setdefault(k,{"key":k,"ads":{},"m":{p:[0,0,0,0,0] for p in PERS},"wk":collections.defaultdict(lambda:[0,0])})
            sp=float(r["spend"]); rs=acts(r,keys); imp=float(r.get("impressions",0)); clk=float(r.get("inline_link_clicks",0) or 0); val=acts(r,keys,"action_values") if b in("stealth","essential","soto") else 0
            m=g["m"][per]; m[0]+=sp; m[1]+=rs; m[2]+=imp; m[3]+=clk; m[4]+=val
            a=g["ads"].setdefault(r["ad_id"],{"id":r["ad_id"],"name":r.get("ad_name"),"campaign":r.get("campaign_name"),"adset":r.get("adset_name"),"status":ad.get("effective_status"),"link":ad.get("preview_shareable_link"),"spend":0,"res":0,"m":{p:[0,0,0,0,0] for p in PERS}})
            am=a["m"][per]; am[0]+=sp; am[1]+=rs; am[2]+=imp; am[3]+=clk; am[4]+=val
            if per=="d90":
                a["spend"]+=sp; a["res"]+=rs
    for r in R[b]["wk"][0]:
        ad=ADS.get(r["ad_id"],{}); k=ckey(ad) if ad else "a"+r["ad_id"]
        if k in G: w=G[k]["wk"][r["date_start"]]; w[0]+=float(r["spend"]); w[1]+=acts(r,keys)
    d1_date=""
    if has_d1:
        dd=collections.Counter(r.get("date_start") for r in d1r[0] if r.get("date_start"))
        if dd: d1_date=dd.most_common(1)[0][0]
        D1_DATES[b]=d1_date
    pid_counts=collections.Counter()
    raw_items=[]
    for k,g in G.items():
        ads=sorted(g["ads"].values(),key=lambda a:-a["spend"])
        top=ADS.get(ads[0]["id"],{}) if ads else {}
        c=top.get("creative",{}) or {}
        afs=c.get("asset_feed_spec") or {}
        pm=afs.get("promotional_metadata") or {}
        pid=pick_page_id(c)
        if not pid:
            for a in ads[1:]:
                pid=pick_page_id((ADS.get(a["id"],{}) or {}).get("creative",{}) or {})
                if pid: break
        if pid: pid_counts[pid]+=1
        clean_ads=[]
        for a in ads:
            row={kk:(round(vv,2) if isinstance(vv,float) else vv) for kk,vv in a.items() if kk!="m"}
            row["m"]={p:[round(x,2) for x in v] for p,v in a["m"].items()}
            clean_ads.append(row)
        oss=c.get("object_story_spec") or {}
        ld=oss.get("link_data") or {}; vd=oss.get("video_data") or {}; td=oss.get("template_data") or {}
        afs_b=[x.get("text","") for x in (afs.get("bodies") or []) if isinstance(x,dict) and x.get("text")]
        afs_t=[x.get("text","") for x in (afs.get("titles") or []) if isinstance(x,dict) and x.get("text")]
        hl=c.get("title") or (afs_t[0] if afs_t else "") or ld.get("name") or vd.get("title") or td.get("name") or ""
        bd=c.get("body") or (afs_b[0] if afs_b else "") or ld.get("message") or vd.get("message") or td.get("message") or ""
        item={"key":k,"name":ads[0]["name"] if ads else k,"type":"Video" if k.startswith("v") else "Image","headline":hl,"body":bd[:220],
            "thumb_url":pick_thumb(c,k),"product_set_id":str(c.get("product_set_id") or ""),"catalog_id":str(pm.get("product_catalog_id") or ""),
            "created":top.get("created_time","")[:10],
            "active":any(a["status"]=="ACTIVE" for a in ads),"m":{p:[round(x,2) for x in v] for p,v in g["m"].items()},
            "wk":sorted([[d,round(s,2),r] for d,(s,r) in g["wk"].items()]),"ads":clean_ads}
        if len(afs_b)>1: item["alt_bodies"]=[x[:220] for x in afs_b[1:8]]
        if len(afs_t)>1: item["alt_titles"]=[x[:140] for x in afs_t[1:8]]
        raw_items.append((item,pid))
    brand_pid=pid_counts.most_common(1)[0][0] if pid_counts else ""
    lst=[]
    for item,pid in raw_items:
        if pid and pid!=brand_pid: item["pid"]=pid
        lst.append(item)
    OUT[b]={"label":label,"creatives":lst}
    if brand_pid: OUT[b]["page_id"]=brand_pid
    if has_d1:
        # yesterday's date (YYYY-MM-DD, ad-account timezone); filled below if this brand had no spend yesterday
        OUT[b]["d1_date"]=d1_date
        ys=d1r[0]
        OUT[b]["d1_total"]=[round(sum(float(r.get("spend",0)) for r in ys),2), round(sum(acts(r,keys) for r in ys),2)]
if D1_DATES:
    known=collections.Counter(d for d in D1_DATES.values() if d)
    fallback=known.most_common(1)[0][0] if known else ""
    for b in D1_DATES:
        if not OUT[b]["d1_date"] and fallback: OUT[b]["d1_date"]=fallback
json.dump(OUT,open(W+"/data.json","w"))
print("STEP_OK", {b:len(v["creatives"]) for b,v in OUT.items()})
'''

# HAVE placeholder is replaced with the list of verified non-placeholder thumbnail files already in the site.
# Only uses images from the ad itself: creative's own media or that ad's own Meta product set.
# Never scrapes external websites or reuses unrelated images.
THUMBS = COMMON + r'''
from PIL import Image, ImageStat
HAVE=set(__HAVE__)
OUT=json.load(open(W+"/data.json"))
T=W+"/thumbs"; os.makedirs(T,exist_ok=True)
for f in os.listdir(T): os.remove(T+"/"+f)

PLACEHOLDER_URL_MARKERS=("75341531_494485104475166_",)
CAT_CACHE={}

def is_placeholder(im):
    try:
        st=ImageStat.Stat(im)
        if max(st.stddev)>=9.0: return False
        w,h=im.size
        if w<20 or h<20: return True
        corners=[im.getpixel((4,4)),im.getpixel((w-5,4)),im.getpixel((4,h-5)),im.getpixel((w-5,h-5))]
        return all(abs(px[0]-234)<=12 and abs(px[1]-233)<=12 and abs(px[2]-229)<=12 for px in corners)
    except Exception:
        return False

def save_valid_image(url, out_path, min_dim=80):
    if not url or any(m in url for m in PLACEHOLDER_URL_MARKERS): return False
    try:
        r=requests.get(url,timeout=18,headers={"User-Agent":"Mozilla/5.0"})
        if not r.ok or len(r.content)<500: return False
        open(out_path,"wb").write(r.content)
        im=Image.open(out_path).convert("RGB")
        if min(im.size)<min_dim or is_placeholder(im):
            os.remove(out_path); return False
        im.thumbnail((520,520)); im.save(out_path,"JPEG",quality=80); return True
    except Exception:
        if os.path.exists(out_path):
            try: os.remove(out_path)
            except Exception: pass
        return False

def catalog_image_urls(obj_id):
    if not obj_id: return []
    if obj_id in CAT_CACHE: return CAT_CACHE[obj_id]
    urls=[]
    try:
        r,e=proxy_execute("GET",f"/{obj_id}/products","metaads",query_params={"fields":"image_url","limit":"5"})
        if not e and isinstance(r,dict) and isinstance(r.get("data"),list):
            for it in r["data"]:
                u=it.get("image_url")
                if isinstance(u,str) and u.startswith(("http://","https://")): urls.append(u)
    except Exception:
        pass
    CAT_CACHE[obj_id]=urls
    return urls

jobs=[]
for b,v in OUT.items():
    for c in v["creatives"]:
        fn=b+"_"+hashlib.md5(c["key"].encode()).hexdigest()[:10]+".jpg"; c["thumb"]="thumbs/"+fn
        if fn not in HAVE and (c.get("thumb_url") or c.get("product_set_id") or c.get("catalog_id")):
            jobs.append((c.get("thumb_url",""), c.get("product_set_id",""), c.get("catalog_id",""), fn))

def dl(j):
    u,ps_id,cat_id,fn=j
    p=T+"/"+fn
    if u and save_valid_image(u,p,min_dim=80): return True
    for cid in (ps_id,):
        for cu in catalog_image_urls(cid):
            if save_valid_image(cu,p,min_dim=120): return True
    return False

with ThreadPoolExecutor(16) as ex: ok=list(ex.map(dl,jobs))
new=set(os.listdir(T))
for b,v in OUT.items():
    for c in v["creatives"]:
        fn=c["thumb"].split("/")[1]
        if fn not in new and fn not in HAVE: c["thumb"]=""
        for tmp in ("thumb_url","product_set_id","catalog_id"): c.pop(tmp,None)
json.dump(OUT,open(W+"/data.json","w"))
zp="/home/user/cpd_bundle.zip"; z=zipfile.ZipFile(zp,"w",zipfile.ZIP_DEFLATED)
z.write(W+"/data.json","data.json")
for f in new: z.write(T+"/"+f,"thumbs/"+f)
z.close()
r,e=upload_local_file(zp)
print("STEP_OK" if not e else "ERRORS", "new_thumbs", sum(ok), "BUNDLE_URL", json.dumps(r) if not e else e)
'''
