from playwright.sync_api import sync_playwright
import json,hashlib,time
with sync_playwright() as pw:
 b=pw.chromium.launch(headless=True)
 p=b.new_page(viewport={'width':1380,'height':980})
 err=[];rows=[]
 p.on('pageerror',lambda e:err.append(str(e)))
 p.on('response',lambda r:err.append(r.status) if r.status>=400 else None)
 r=p.goto("'+__import__('pathlib').Path('TideBot.html').resolve().as_uri()+'")
 assert r.body()==open('TideBot.html','rb').read()
 def state(name,delay=.15):
  time.sleep(delay)
  rows.append([name]+[p.locator('#'+k).inner_text(timeout=1500) for k in ['pg','st','m','timeHint']]+[hashlib.sha256(p.locator('canvas').screenshot()).hexdigest()[:8]])
 def click(k):
  p.locator('#'+k).click(timeout=2500);state(k)
 state('load')
 for k in ['next','syncNow','next','tap','next','tap']:click(k)
 state('both',1.25)
 p.screenshot(path='dual.png')
 for k in ['tap','hold','next']:click(k)
 p.locator('canvas').dblclick();state('dblclick',.65)
 click('next')
 if '专注' in rows[-1][1]:click('tap')
 state('end',.55)
 json.dump(dict(version=b.version,results=rows,errors=err),open('web.json','w'),ensure_ascii=True)
 print([(a,c,d,g) for a,c,d,e,f,g in rows],err)
 b.close()

