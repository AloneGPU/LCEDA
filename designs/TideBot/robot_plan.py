"""Offline A0 logical net to real robot library symbol mapping. No EDA write."""
from pathlib import Path
import json,re
P=Path('evidence/robot')
nets={}
for net in re.findall(r'\(\n([^()]+?)\n\)',Path('TideBot.net').read_text('utf8')):
 name,*pins=net.splitlines()
 for p in pins:nets[p]=name
for k,v in {'A1B12':'GND','B1A12':'GND','A4B9':'VBUS','B4A9':'VBUS','1':'GND','2':'GND','3':'GND','4':'GND','A8':'NC','B8':'NC'}.items():nets['J1-'+k]=v
for sw,n in [('SW1','EN'),('SW2','BOOT')]:
 for j in range(1,5):nets[f'{sw}-{j}']=n if j<=2 else 'GND'
for j in [2,3,9,11]:nets['U3-'+str(j)]='NC'
for i in range(3):
 rows=json.load(open(P/f'place{i}.json',encoding='utf-8-sig'))['value'][1]
 plan=[]
 for r,x,y,pins in rows:
  for num,desc,a,b,t in pins:
   key=r+'-'+num
   name=nets[key]
   length=70 if r in ['U1','U3','J2','J3','J4'] else 50
   if r=='J1':length=60
   if r=='U4':length=45
   if r=='U1' and num=='18':length=45
   if r in ['C8','C10','C3','C4','R3','R4','R5','R6','R7','SW1','SW2','C7','C14','L1','C1']:length=45
   line=[a,b,a+({0:length,180:-length}.get(t,0)),b+({90:30,270:-30}.get(t,0))]
   if t in (90,270):line.extend([a-45,line[-1]])
   plan.append([key,name,line])
 (P/f'plan{i}.json').write_text(json.dumps(plan),encoding='utf8')
 print(i,len(rows),len(plan))
