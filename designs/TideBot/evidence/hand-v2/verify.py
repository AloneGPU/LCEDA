from pathlib import Path
import math,json,re
base=Path(__file__).resolve().parent
def load(k):
 j=json.loads((base/(k+'.json')).read_text('utf-8-sig'))
 return j.get('value',j)
sch=load('rearSch')
assert sch['drc']==[]
dr=load('rearFinalDR')
assert dr['dr']['state']=='passed' and dr['count']==dr['air']==0
assert (dr['parts'],dr['tracks'],dr['vias'])==(71,827,212)
p=load('capture')['pcb']
parts={f['designator']:f for f in p['footprints']}
assert len(parts)==len(p['footprints'])==71
j=parts['J2']
assert j['layer']=='BOTTOM'
labels=['GND','3V3','SCL','SDA','RES','DC','CS','BLK']
for i,a in enumerate(sorted(j['pads'],key=lambda a:-a['x'])):
 assert a['number']==str(i+1) and abs(a['x']-8.89+i*2.54)<.01
 assert a['net']==['GND','3V3','SPI_SCK','SPI_MOSI','LCD_RST','LCD_DC','LCD_CS','LCD_BLK'][i]
 assert any(t['text']==labels[i] and abs(t['y']-48.95)<.03 and abs(t['x']-j['x']-a['x'])<.6 for t in p['silkTexts'])
for f in parts.values():
 if f['layer']=='BOTTOM' and f!=j:
  assert f['y']+max(f['width'],f['height'])/2<j['y']-43.72+2, f['designator']
print('Rear connector pin order, labels, provisional SMD projection check passed')
b=load('rearFinalPCB')
s=sch['net'].replace('\r','')
for r,u,k,pads in b['parts']:
 t=s.split('DESIGNATOR\n'+r+'\n')[1].split('\n]')[0]
 assert 'Unique ID\n'+u+'\n' in t and 'Supplier Part\n'+k+'\n' in t,r
print('71 designators, unique IDs and supplier codes checked')
for n in ('USB_DM','USB_DP','D-','D+','UART_TX','SW'):
 lines=[l for l in b['lines'] if l[1]==n]
 print(n,round(sum(math.hypot(x-a,y-b) for _,_,_,x,y,a,b in lines),3),'mm',sum(v['net']==n for v in p['vias']),'vias')
 if n in ('USB_DM','USB_DP','UART_TX'):assert all(l[2]==1 for l in lines) and not any(v['net']==n for v in p['vias'])
print('Native ERC, DRC and ratlines clear. Separate workbench summary',load('audit')['summary'])
