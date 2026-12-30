from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor as H
from pathlib import Path
import json,csv,math,collections
D=Path(__file__).parent
data=json.loads((D/'design.json').read_text('utf8'))
parts=data['parts']
pages=json.loads((D/'pages.json').read_text('utf8'))
lookup={c['ref']:c for c in parts}
groups=collections.defaultdict(list)
for c in parts:groups[c['id']].append(c)
with (D/'BOM.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['立创编号','型号','数量','位号','规格或用途','库封装','制造商','资料'])
 for k,cs in groups.items():
  c=cs[0];w.writerow([k,c['mpn'],len(cs),', '.join(x['ref'] for x in cs),' / '.join(dict.fromkeys(x['value'] for x in cs)),c['fp'],c.get('manufacturer'),c.get('source')])
with (D/'pins.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['位号','立创编号','脚号','引脚名','网名','对应焊盘数'])
 for c in parts:
  for p in c['pins']:w.writerow([c['ref'],c['id'],p['number'],p['name'],p.get('net'),sum(q['n']==p['number'] for q in c['pads'])])
pdfmetrics.registerFont(TTFont('cn','C:/Windows/Fonts/msyh.ttc',subfontIndex=0))
W,Ht=1200,850
p=canvas.Canvas(str(D/'SolarDAQ.pdf'),pagesize=(W,Ht))
p.setTitle('SolarDAQ | 原理图与布局审查')
ink='#122D41';green='#007362';orange='#A44A1A';light='#E8F3F3';muted='#496578'
def t(x,y,s,size=11,color=ink,font='cn',align='L'):
 p.setFillColor(H(color));p.setFont(font,size)
 {'L':p.drawString,'R':p.drawRightString,'C':p.drawCentredString}[align](x,y,str(s))
def rect(x,y,w,h,col,r=0):
 p.setFillColor(H(col));p.roundRect(x,y,w,h,r,fill=1,stroke=0)
def line(x,y,u,v,color=green,width=1):
 p.setStrokeColor(H(color));p.setLineWidth(width);p.line(x,y,u,v)
def header(i,title,sub):
 rect(0,0,W,Ht,'#FFFFFF');rect(0,841,W,9,green)
 t(39,800,'SOLARDAQ    /    A',15,green,'Helvetica-Bold');t(1160,800,'DESIGN REVIEW     %02d  /  08'%i,12,muted,'Helvetica-Bold','R')
 t(38,753,title,28);t(39,723,sub,13,muted);line(40,705,1160,705,'#BDD4D7')
 line(40,44,1160,44,'#BDD4D7');t(40,21,'原型审查稿   /   尚未布线，未完成客户端 ERC、DRC 和实物测试。禁止直接投板。',11,orange)
 t(1160,21,'STM32F103C8T6    +    ESP32-WROOM-32E-N4',10,muted,'Helvetica-Bold','R')
header(1,'太阳能智能数据采集板','110 × 82 mm    /    4 层目标叠层    /    75 件    /    49 个网络    /    317 个焊盘    /    位置由库焊盘和初步布局生成')
X,Y,K=40,83,7.25
rect(X,Y,110*K,82*K,'#123E43',8)
for c in parts:
 x,y=X+K*c['x'],Y+K*c['y']
 if c['ref'].startswith('U'):
  w,h={'U1':(3,3),'U2':(4,3),'U3':(3,3),'U4':(7,7),'U5':(25.5,18),'U6':(10,10),'U7':(1.5,1.5),'U8':(10,4)}[c['ref']]
  rect(x-w*K/2-(3*K if c['ref']=='U5' else 0),y-h*K/2,w*K,h*K,'#091E2C',2)
 for a in c['pads']:
  b=a['shape'];u=x+K*a['x']*.0254;v=y+K*a['y']*.0254
  if b.get('path'):
   q=[z for z in b['path'] if isinstance(z,(float,int))]
   path=p.beginPath();path.moveTo(x+K*q[0]*.0254,y+K*q[1]*.0254)
   for j in range(2,len(q),2):path.lineTo(x+K*q[j]*.0254,y+K*q[j+1]*.0254)
   path.close();p.setFillColor(H('#EBAE61'));p.drawPath(path,fill=1,stroke=0)
  else:
   w,h=b['width']*.0254*K,b['height']*.0254*K
   if a['angle']%180:w,h=h,w
   rect(u-w/2,v-h/2,w,h,'#EBAE61',min(w,h)*.2)
   if a.get('hole') and a['hole']['width']>0:
    p.setFillColor(H('#FFFFFF'));p.circle(u,v,a['hole']['width']*K*.0127,fill=1,stroke=0)
 t(x,y+(13 if c['ref'].startswith('J') else -2.3),c['ref'],8 if c['ref'][0] in 'UJ' else 6.3,'#FFFFFF','Helvetica-Bold','C')
for j,(head,sub) in enumerate([('能源与测量','U1 充电管理   U2 稳压   U3 计量'),('采集与无线','U4 实时采集   U5 Wi-Fi / BLE'),('定位与气象','U6 有源 GNSS   U7 温湿度'),('四线桥称重','U8 HX711   R19 单点接地'),('布局待办','天线净空、开关环路、开尔文取样'),('验证边界','焊盘位置示意，未生成覆铜和走线')]):
 y=640-j*96;t(866,y,head,17,green);t(866,y-25,sub,12);line(866,y-50,1158,y-50,'#D8E6E9')
p.showPage()
titles=['光伏输入、充电与电池保护','升降压与电池计量','STM32 采集与调试','ESP32 无线与下载','GNSS 定位与环境传感','称重桥与模拟地']
notes=['J2 要求带 10 kΩ NTC 的单节保护电池。R21 从 F2 前端取样。TMR、ITERM 采用默认配置。','R5 为 20 mΩ，放电为正。R6 / R7 设置 3.3 V。SH_P 与 SH_N 应从分流器两端独立引出。','采用内部 HSI。PB6 / PB7 共享 I²C。PA9 / PA10 对接 ESP32，PA2 / PA3 对接 GNSS。','IO0 通过 J7 接地后复位进入下载模式。J6 是 3.3 V 逻辑电平串口，不提供供电针脚。','J8 接兼容的有源天线。U7 中心裸片区不放铜和锡膏，远离热源并留通风口。','模拟地与数字地经 R19 单点连接。HX711 使用外部滤波电源、片内时钟、10 SPS。']
for no,page in enumerate(pages):
 header(no+2,titles[no],notes[no])
 major=[s for s in page['symbols'] if len(s['pins'])>4];minor=[s for s in page['symbols'] if s not in major]
 for j,s in enumerate(major):
  x=315+555*j if len(major)>1 else 600
  top=646;cnt=math.ceil(len(s['pins'])/2);dy=min(23,357/cnt)
  t(x-127,664,s['ref']+'    '+s['value'],14,ink,'Helvetica-Bold')
  rect(x-128,top-cnt*dy-8,256,cnt*dy+8,light,6)
  for i,a in enumerate(s['pins']):
   side=-1 if i<cnt else 1;y=top-7-(i%cnt+.5)*dy
   t(x+side*118,y-3,a['name'],9.3,ink,'Helvetica','R' if side==1 else 'L')
   t(x+side*135,y+3,a['number'],7,muted,'Helvetica','L' if side==1 else 'R')
   line(x+side*128,y,x+side*161,y,green if a.get('net') else '#AFBFC5')
   t(x+side*166,y-3,a.get('net','×'),9.5,green if a.get('net') else muted,'cn','L' if side==1 else 'R')
  if len(major)==1:
   t(47,640,lookup[s['ref']]['id'],18,green,'Helvetica-Bold');t(47,615,'库引脚  '+str(len(s['pins'])),12,muted);t(47,593,'×  设计留空',11,muted)
 for j,s in enumerate(minor):
  x=40+(j%6)*188;y=204-(j//6)*73
  rect(x,y,178,66,'#F1F6F8',4)
  t(x+7,y+49,s['ref'],11,ink,'Helvetica-Bold');t(x+170,y+49,s['value'],9,muted,'cn','R')
  for i,a in enumerate(sorted(s['pins'],key=lambda q:int(q['number']))):
   yy=y+32-i*15 if len(s['pins'])<=2 else y+31-(i%2)*15
   xx=x+9+(i//2)*82
   t(xx,yy,a['number'],9,muted,'Helvetica');line(xx+10,yy+3,xx+20,yy+3)
   t(xx+24,yy,a.get('net','×'),9,green,'cn')
 p.showPage()
header(8,'接口与装配核对表','针脚顺序按库编号。线束颜色、方向和极性须依据实物复核。相同网名跨页相连，× 表示预留或有意开路。')
for i in range(1,10):
 c=lookup['J'+str(i)];y=652-(i-1)*49
 if i%2:rect(40,y-13,1120,43,'#EFF6F7',4)
 t(55,y,c['ref'],13,green,'Helvetica-Bold');t(120,y,c['value'],12);t(330,y,c['id'],11,muted)
 t(490,y,'       '.join(a['number']+'   '+a.get('net','×') for a in sorted(c['pins'],key=lambda p:int(p['number']))),12)
for i,n in enumerate(['电源限定    6 V / 10 W 光伏板，需核实最低温度下的开路电压。1S 锂离子电池的保护板和温度探头不可省略。','计量校准    测量电池端电压及双向电流。需要对保险丝前的 330 Ω 取样支路、分流器容差和零点偏差进行校准。','投板阻断    仍需实际导入核对、层叠确认、铜皮与走线设计、安规和热验证、射频匹配、称重标定及客户端检查。']):
 t(45,184-i*43,n,12,ink)
p.showPage();p.save()
