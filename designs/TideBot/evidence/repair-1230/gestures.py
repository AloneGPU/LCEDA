from playwright.sync_api import sync_playwright
import json,time
with sync_playwright() as pw:
 b=pw.chromium.launch()
 p=b.new_page();p.goto(''+__import__('pathlib').Path('TideBot.html').resolve().as_uri()+'')
 def state(k):
  time.sleep(.14)
  result.append([k]+[p.locator('#'+s).inner_text(timeout=1800) for s in ('pg','m','st')])
 result=[]
 for k in ['shake','nap','left','right','pet']:
  p.locator('#'+k).click(timeout=2000);state(k)
 for i in range(4):
  p.locator('canvas').dblclick(delay=70,timeout=2500)
  time.sleep(.48);state('double70')
 p.locator('#next').click();p.locator('#next').click()
 p.locator('canvas').click(delay=112);time.sleep(.54);state('tap112')
 p.locator('canvas').click(delay=112);time.sleep(.54);state('tap112')
 p.locator('canvas').click(delay=1800);state('hold1800')
 print(result);json.dump(result,open('gestures.json','w'))
 b.close()

