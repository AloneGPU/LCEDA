from pathlib import Path
import json,re,csv
p=Path('evidence/s3')
v=json.load(open(p/'audit.json',encoding='utf-8-sig'))['value']
s=v['net'].replace('\r','')
Path('robot.net').write_text(s,encoding='utf8')
expected={k:n for i in range(3) for k,n,l in json.load(open(Path('evidence/robot')/f'plan{i}.json')) if n!='NC' and not k.startswith(('U1-','R4-','R6-'))}
expected.update({'U1-'+str(k):v for k,v in {"1":"GND","2":"3V3","3":"EN","4":"I2C_SDA","5":"I2C_SCL","13":"USB_DM","14":"USB_DP","17":"LCD_DC","18":"LCD_CS","19":"SPI_MOSI","20":"SPI_SCK","21":"LCD_RST","22":"TOUCH","27":"BOOT","36":"UART_RX","37":"UART_TX","40":"GND","41":"GND"}.items()})
actual={}
for block in re.findall(r'^\(\n(.+?)\n\)$',s,re.M|re.S):
 n,*pins=block.splitlines()
 for row in pins:
  pin=row.split()[0]
  assert pin not in actual,pin
  actual[pin]=n.strip()
diff=[(k,expected.get(k),actual.get(k)) for k in sorted(set(expected)|set(actual)) if expected.get(k)!=actual.get(k)]
fields=['DESIGNATOR','PARTTYPE','Supplier Part','Manufacturer Part','FOOTPRINT','Add into BOM']
parts=[]
for b in s.split('\n[\n')[1:]:
 a=b.split('\n]')[0].splitlines()
 parts.append([a[a.index(k)+1] if k in a else '' for k in fields])
with open('robot-BOM.csv','w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(fields);w.writerows(parts)
print(len(parts),len(set(actual.values())),len(actual),len(diff),diff[:8],v['drc'])
print([r[:3] for r in parts if not all(r) or r[0] in ('C11','L1','C2','C3')])
assert len(parts)==36 and not diff and not v['drc']
assert any(r[0]=='U1' and r[2]=='C2913202' and r[3]=='ESP32-S3-WROOM-1-N16R8' for r in parts)
