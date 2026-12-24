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
    for name,ex in [("d7",{"date_preset":"last_7d"}),("d30",{"date_preset":"last_30d"}),("d90",{"date_preset":"last_90d"}),("wk",{"date_preset":"last_90d","time_increment":"7"})]:
        res[name]=pull(a,ex)
    return k,res
with ThreadPoolExecutor(10) as ex: R=dict(ex.map(job,ACCTS))
json.dump(R,open(W+"/insights.json","w"))
errs={k:{n:x[1] for n,x in v.items() if x[1]} for k,v in R.items()}; errs={k:v for k,v in errs.items() if v}
print("ERRORS" if errs else "STEP_OK", json.dumps(errs)[:1500], sum(len(v["d90"][0]) for v in R.values()))
'''

ADS = COMMON + r'''
R=json.load(open(W+"/insights.json"))
CF="creative.thumbnail_width(600).thumbnail_height(600){id,name,title,body,video_id,image_hash,image_url,thumbnail_url,object_type,asset_feed_spec{videos,images}}"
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
    if k.startswith("i") and c.get("image_url"): return c["image_url"]
    if c.get("thumbnail_url"): return c["thumbnail_url"]
    afs=c.get("asset_feed_spec") or {}
    for im in (afs.get("images") or []):
        if im.get("url"): return im["url"]
    for vd in (afs.get("videos") or []):
        if vd.get("thumbnail_url"): return vd["thumbnail_url"]
    return c.get("image_url") or ""
OUT={}
for b,(keys,label) in RES.items():
    G={}
    for per in ["d7","d30","d90"]:
        for r in R[b][per][0]:
            ad=ADS.get(r["ad_id"],{}); k=ckey(ad) if ad else "a"+r["ad_id"]
            g=G.setdefault(k,{"key":k,"ads":{},"m":{p:[0,0,0,0,0] for p in ["d7","d30","d90"]},"wk":collections.defaultdict(lambda:[0,0])})
            sp=float(r["spend"]); rs=acts(r,keys); imp=float(r.get("impressions",0)); clk=float(r.get("inline_link_clicks",0) or 0); val=acts(r,keys,"action_values") if b in("stealth","essential","soto") else 0
            m=g["m"][per]; m[0]+=sp; m[1]+=rs; m[2]+=imp; m[3]+=clk; m[4]+=val
            a=g["ads"].setdefault(r["ad_id"],{"id":r["ad_id"],"name":r.get("ad_name"),"campaign":r.get("campaign_name"),"adset":r.get("adset_name"),"status":ad.get("effective_status"),"link":ad.get("preview_shareable_link"),"spend":0,"res":0,"m":{p:[0,0,0,0,0] for p in ["d7","d30","d90"]}})
            am=a["m"][per]; am[0]+=sp; am[1]+=rs; am[2]+=imp; am[3]+=clk; am[4]+=val
            if per=="d90":
                a["spend"]+=sp; a["res"]+=rs
    for r in R[b]["wk"][0]:
        ad=ADS.get(r["ad_id"],{}); k=ckey(ad) if ad else "a"+r["ad_id"]
        if k in G: w=G[k]["wk"][r["date_start"]]; w[0]+=float(r["spend"]); w[1]+=acts(r,keys)
    lst=[]
    for k,g in G.items():
        ads=sorted(g["ads"].values(),key=lambda a:-a["spend"])
        top=ADS.get(ads[0]["id"],{}) if ads else {}
        c=top.get("creative",{}) or {}
        clean_ads=[]
        for a in ads:
            row={kk:(round(vv,2) if isinstance(vv,float) else vv) for kk,vv in a.items() if kk!="m"}
            row["m"]={p:[round(x,2) for x in v] for p,v in a["m"].items()}
            clean_ads.append(row)
        lst.append({"key":k,"name":ads[0]["name"] if ads else k,"type":"Video" if k.startswith("v") else "Image","headline":c.get("title") or "","body":(c.get("body") or "")[:220],
            "thumb_url":pick_thumb(c,k),"created":top.get("created_time","")[:10],
            "active":any(a["status"]=="ACTIVE" for a in ads),"m":{p:[round(x,2) for x in v] for p,v in g["m"].items()},
            "wk":sorted([[d,round(s,2),r] for d,(s,r) in g["wk"].items()]),"ads":clean_ads})
    OUT[b]={"label":label,"creatives":lst}
json.dump(OUT,open(W+"/data.json","w"))
print("STEP_OK", {b:len(v["creatives"]) for b,v in OUT.items()})
'''

# HAVE placeholder is replaced with the list of thumbnail files already in the site.
THUMBS = COMMON + r'''
from PIL import Image, ImageStat
HAVE=set(__HAVE__)
OUT=json.load(open(W+"/data.json"))
T=W+"/thumbs"; os.makedirs(T,exist_ok=True)
for f in os.listdir(T): os.remove(T+"/"+f)
jobs=[]
for b,v in OUT.items():
    for c in v["creatives"]:
        fn=b+"_"+hashlib.md5(c["key"].encode()).hexdigest()[:10]+".jpg"; c["thumb"]="thumbs/"+fn
        if fn not in HAVE and c.get("thumb_url"): jobs.append((c["thumb_url"],fn))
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
def dl(j):
    u,fn=j
    try:
        r=requests.get(u,timeout=20)
        if r.ok and len(r.content)>500:
            p=T+"/"+fn; open(p,"wb").write(r.content)
            im=Image.open(p).convert("RGB")
            if is_placeholder(im):
                os.remove(p); return False
            im.thumbnail((520,520)); im.save(p,"JPEG",quality=80); return True
    except Exception: pass
    return False
with ThreadPoolExecutor(24) as ex: ok=list(ex.map(dl,jobs))
new=set(os.listdir(T))
for b,v in OUT.items():
    for c in v["creatives"]:
        fn=c["thumb"].split("/")[1]
        if fn not in new and fn not in HAVE: c["thumb"]=""
        c.pop("thumb_url",None)
json.dump(OUT,open(W+"/data.json","w"))
zp="/home/user/cpd_bundle.zip"; z=zipfile.ZipFile(zp,"w",zipfile.ZIP_DEFLATED)
z.write(W+"/data.json","data.json")
for f in new: z.write(T+"/"+f,"thumbs/"+f)
z.close()
r,e=upload_local_file(zp)
print("STEP_OK" if not e else "ERRORS", "new_thumbs", sum(ok), "BUNDLE_URL", json.dumps(r) if not e else e)
'''
