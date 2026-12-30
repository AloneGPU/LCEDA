from pathlib import Path
import json, csv, collections, zipfile, hashlib
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor
from PIL import Image
D=Path(__file__).parent
S=D.parents[1]/'.cache'/'solar-daq'
def load(n):
 a=json.loads((S/(n+'.json')).read_bytes())
 return a.get('value',a)
p=load('capture')['project']['capture']
sch=load('finalsch')
b=load('shaped')
a=load('finalsch-audit')
parts=json.loads((D/'design.json').read_bytes())['parts']
h=next(x['otherProperty'] for x in load('lib')['dev'] if x['uuid'].startswith('a8ab073'))
groups=collections.defaultdict(list)
pads=collections.Counter((q['ref'],q['number'],q['net']) for q in b['pads'])
for c in parts:
 if c['id']=='C492403':
  assert h['Supplier Part']==c['id']
  c.update(mpn=h['Manufacturer Part'],manufacturer=h['Manufacturer'],source=h['Datasheet'])
 groups[c['id']].append(c)
assert len(groups)==36 and len(parts)==75 and not a['diff'] and a['nets']==49 and a['connectedPins']==244
assert p['officialRatlines']==203 and p['officialDrc']['total']==252 and {v['errorType'] for v in p['officialDrc']['violations']}=={'No Connection'}
assert p['schematicCheck']['errors']==p['schematicCheck']['warnings']==0 and not b['copper'] and not b['vias']
with (D/'BOM.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['立创编号','型号','数量','位号','规格或用途','库封装','制造商','资料'])
 for k,cs in groups.items():
  c=cs[0];w.writerow([k,c['mpn'],len(cs),', '.join(x['ref'] for x in cs),' / '.join(dict.fromkeys(x['value'] for x in cs)),c['fp'],c.get('manufacturer'),c.get('source')])
with (D/'pins.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['位号','立创编号','脚号','引脚名','网名','对应焊盘数'])
 for c in parts:
  for q in c['pins']:
   n=pads.pop((c['ref'],q['number'],q.get('net','')))
   w.writerow([c['ref'],c['id'],q['number'],q['name'],q.get('net'),n])
assert not pads
(D/'GPT-P1.net').write_bytes(sch['netlist'].encode())
a.update(checkedAt=p['officialDrc']['ranAt'],ercErrors=0,ercWarnings=0,pcbPads=len(b['pads']),pcbRatlines=203,pcbDrc={'No Connection':252},traces=0,vias=0)
(D/'GPT-check.json').write_text(json.dumps(a,ensure_ascii=False,indent=2),'utf8')
pdfmetrics.registerFont(TTFont('cn','C:/Windows/Fonts/msyh.ttc',subfontIndex=0))
pdf=canvas.Canvas(str(D/'GPT-review.pdf'),pagesize=(1200,870))
pdf.setTitle('SolarDAQ | GPT 工程设计复核')
def t(x,y,s,z=15,color='#17344A'):
 pdf.setFont('cn',z);pdf.setFillColor(HexColor(color));pdf.drawString(x,870-y,s)
def head(num,title):
 t(43,40,'SOLARDAQ    /    GPT     +     BOARD 1                                      2026.12.27',13,'#087F79')
 t(1090,40,'0'+str(num)+'   /   03',13)
 t(43,86,title,28)
head(1,'太阳能智能采集器    /    原理图已校对，PCB 待布线')
for i,(x,y) in enumerate([('75','实装位号'),('36','立创料号'),('49','网络'),('244','已连接引脚'),('0','ERC 报告项'),('203','PCB 飞线')]):
 t(45+i*190,150,x,28,'#067769' if i<5 else '#B44424');t(45+i*190,178,y)
for i,(title,lines) in enumerate([
('电源与电池监测',['J1 接 6 V / 10 W 光伏板。BQ24074 采用线性充电与电源路径管理，无 MPPT。TPS63020 输出目标为 3.3 V。','J2 按脚号接电池正极、10 kΩ NTC、负极。仅适配带保护的单节 4.2 V 满充锂电。接通前核实极性、温度曲线与电芯允许充电电流。','INA226 监测电池端。R5 为 20 mΩ，放电为正，充电为负。需校准零点、增益与电压采样误差。']),
('控制与采集',['STM32F103C8T6 使用内部时钟。PA9 / PA10 接 ESP32，PA2 / PA3 接 GNSS，PA0 接 PPS。PB6 / PB7 连接 SHT40 与 INA226。','PA4 / PA5 接 HX711 时钟与数据。J9 按脚号接 E+、E−、A+、A−。称重桥与 J8 有源 GNSS 天线外接。','J3 为 SWD，J4 为复位，J5 为 BOOT0。J6 依次为 GND、RX0、TX0、EN，使用 3.3 V 逻辑。J7 为 ESP32 下载跳线。']),
('客户端复读结果',['P1 共 12 个功能框，218 条导线。310 个引脚中 66 个标记不连接。原生网表与目标逐脚比对无差异，318 个 PCB 焊盘网络一致。','PCB1 尺寸 110 × 82 mm。试布撤回后无走线、无过孔、无铺铜。客户端报告 252 项未连接，飞线与违规按不同口径统计。','AGND 与 GND 通过 R19 单点连接。物理回流分区待布线和铺铜落实，不提供电气隔离。']),
('投板前必须完成',['确认编辑器 4 铜层与物理叠层 2 铜层的差异。按 SHT40 要求复核 U7 中心焊盘、钢网与下方禁铜。检查天线净空与射频阻抗。','核实光伏板低温开路电压、弱光启动、充电温升、反接风险及 Wi-Fi 发射峰值供电。优先布置开关回路、反馈与分流电阻开尔文采样。','完成布线、铺铜、丝印与独立 DRC 后再评审。尚无样机、固件联调或实物精度测试结果。'])]):
 y=237+i*151;t(44,y,title,19,'#087F79' if i<3 else '#B44424')
 for j,line in enumerate(lines):
  assert pdfmetrics.stringWidth(line,'cn',15)<1110
  t(44,y+32+j*28,line)
pdf.showPage()
for i,n,title in [(2,'GPT-P1','P1    /    十二个功能分区与网络连接'),(3,'GPT-PCB1','PCB1    /    客户端布局快照，未完成布线')]:
 head(i,title)
 path=D/(n+'.png');w,h=Image.open(path).size;r=min(1140/w,740/h)
 pdf.drawImage(str(path),(1200-w*r)/2,18+(740-h*r)/2,w*r,h*r,mask='auto');pdf.showPage()
pdf.save()
with zipfile.ZipFile(D/'GPT-SolarDAQ.zip','w',zipfile.ZIP_DEFLATED) as z:
 for name in ['GPT-SolarDAQ.epro2','GPT-review.pdf','GPT-P1.png','GPT-PCB1.png','GPT-P1.net','BOM.csv','pins.csv','GPT-check.json']:
  z.write(D/name,name)
