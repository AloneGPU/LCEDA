from playwright.sync_api import sync_playwright
import json,time
with sync_playwright() as pw:
 b=pw.chromium.launch(); p=b.new_page()
 out=[]
 for delay in [0,45,70,100,130]:
  p.goto(''+__import__('pathlib').Path('TideBot.html').resolve().as_uri()+'');time.sleep(.2)
  for k in range(3):
   old=p.locator('#pg').inner_text()
   p.locator('canvas').dblclick(delay=delay,timeout=1800)
   time.sleep(.68)
   new=p.locator('#pg').inner_text()
   names=['宠物','时钟','专注','秒表']
   out.append([delay,old,new,(names.index(new)-names.index(old))%4])
 json.dump(out,open('double.json','w'));print(out);b.close()

