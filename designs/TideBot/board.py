"""TideBot A0 logical board design. Source for PDF/BOM/Protel2 and local review."""
import csv,collections,subprocess,sys,json
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
P=Path(__file__).resolve().parent
parts={};nets=collections.defaultdict(list)
def add(ref,name,pins,foot='R0603',sku=''):
 if isinstance(pins,str):pins=dict(enumerate(pins.split(),1))
 assert ref not in parts
 parts[ref]=(name,pins,foot,sku)
 for n,net in pins.items():
  if net!='NC':nets[net].append(f'{ref}-{n}')
def caps(prefix,ns):
 for i,v in ns.items():add('C'+str(i),v,prefix+' GND','C0805' if v in ['10uF','22uF'] else 'C0603')
add('J1','USB-C 2.0',dict(zip('A1 A4 A5 A6 A7 A8 A9 A12 B1 B4 B5 B6 B7 B8 B9 B12 SH'.split(),'GND VBUS CC1 D+ D- NC VBUS GND GND VBUS CC2 D+ D- NC VBUS GND GND'.split())),'16P / TBD')
add('R1','5.1k','CC1 GND');add('R2','5.1k','CC2 GND')
add('F1','PTC 0.75A*','VBUS VIN5','1206 TBD')
add('U2','AP63203WU-7','3V3 VIN5 VIN5 GND SW BST','TSOT26','C780769')
add('L1','3.9uH','SW 3V3','Shielded TBD');add('C1','100nF','BST SW','C0603')
caps('VIN5',{2:'10uF'});caps('3V3',{3:'22uF',4:'22uF',5:'10uF',6:'100nF'})
add('U1','ESP32-C3-WROOM-02-N4','3V3 EN I2C_SDA I2C_SCL SPI_SCK SPI_MOSI STRAP8 BOOT GND LCD_CS UART_RX UART_TX USB_DM USB_DP LCD_DC STRAP2 LCD_RST TOUCH GND','20x18mm','C2934560')
for i,k in enumerate(['EN','STRAP8','BOOT','STRAP2','LCD_CS'],3):add(f'R{i}','10k','3V3 '+k)
caps('EN',{7:'1uF'})
add('SW1','RESET','EN GND','NO');add('SW2','BOOT','BOOT GND','NO')
add('R8','22R','D- USB_DM');add('R9','22R','D+ USB_DP')
add('U3','LIS3DHTR','3V3 NC NC I2C_SCL GND I2C_SDA GND 3V3 NC GND NC GND GND 3V3 GND GND','LGA16','C15134')
add('R10','4.7k','3V3 I2C_SDA');add('R11','4.7k','3V3 I2C_SCL')
caps('3V3',{8:'100nF',9:'10uF',10:'100nF'})
add('U4','TTP223-BA6','TOUCH GND SENSE GND 3V3 GND','SOT23-6')
add('E1','TOUCH PAD','SENSE','PCB copper')
add('C11','DNP / tune','SENSE GND','C0603')
caps('3V3',{12:'100nF',13:'10uF',14:'100nF'})
add('J2','ST7789 240x240','3V3 GND SPI_MOSI SPI_SCK LCD_CS LCD_DC LCD_RST 3V3','1x8 logic')
add('J3','I2C EXT','3V3 GND I2C_SDA I2C_SCL','1x4 P2.54')
add('J4','UART EXT','GND UART_TX UART_RX 3V3','1x4 P2.54')
assert all(len(v)>1 for v in nets.values())
with open('BOM.csv','w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f);w.writerow(['位号','名称','数量','封装或接口','立创编号','装配'])
 for ref,(name,_,foot,sku) in parts.items():w.writerow([ref,name,1,foot,sku or 'TBD','不装' if ref=='C11' else '板上电极' if ref=='E1' else '待核封装'])
net=P/'TideBot.net'
net.write_text(''.join(f'[\nDESIGNATOR\n{k}\nPARTTYPE\n{v[0]}\nFOOTPRINT\n{v[2]}\n]\n' for k,v in parts.items())+''.join('(\n'+k+'\n'+'\n'.join(v)+'\n)\n' for k,v in nets.items()),encoding='utf8')
c=canvas.Canvas('TideBot-A0.pdf',pagesize=(842,595))
def txt(x,y,s,size=11,col='#254657',font='Helvetica'):
 c.setFillColor(HexColor(col));c.setFont(font,size);c.drawString(x,595-y,str(s))
def zh(x,y,s,sz=11):txt(x,y,s,sz,'#143942','STSong-Light')
def rect(x,y,w,h,col):
 c.setFillColor(HexColor(col));c.roundRect(x,595-y-h,w,h,6,stroke=0,fill=1)
def block(ref,x,y):
 name,pins,_,_=parts[ref];rect(x,y,243,32+len(pins)*16,'#ebf3f0')
 txt(x+10,y+17,ref+'   '+name,11,'#105e60','Helvetica-Bold')
 for j,(n,s) in enumerate(pins.items()):
  yy=y+35+j*16;txt(x+12,yy,n,9);c.setStrokeColor(HexColor('#6eaba9'));c.line(x+42,599-yy,x+104,599-yy)
  txt(x+114,yy,s,10,'#b95033' if s in ['3V3','VIN5','VBUS'] else '#14566c','Courier-Bold')
def group(keys,x,y):
 for ref in keys.split():
  name,pins,*_=parts[ref];txt(x,y,ref,10,'#0b6163','Helvetica-Bold');txt(x+34,y,name,10)
  txt(x+110,y,' - '.join(pins.values()),9,'#31545c','Courier');y+=22
for i,title in enumerate(['电源与 USB-C 输入','主控、启动与扩展排针','显示、触摸与三轴加速度'],1):
 rect(0,0,842,595,'#fcfbf5');txt(34,38,'TIDE / 0'+str(i),16,'#167c7a','Helvetica-Bold');zh(185,40,title,19)
 txt(676,38,'A0    /    ENGINEERING',10);c.setStrokeColor(HexColor('#c3d7d0'));c.line(34,535,808,535)
 if i==1:
  block('J1',34,83);block('U2',299,83);group('R1 R2 F1 C1 C2 L1 C3 C4',560,105)
  zh(299,318,'反馈端从电感后端取样。功率环路紧凑，输入输出电容就近布置。')
  zh(299,346,'USB 数据线经 R8、R9 到主控。两根 CC 各自下拉。')
  zh(34,455,'仅 USB 供电。保险丝按实际负载与温升复选。USB 口静电保护及插座封装待确定。')
 elif i==2:
  block('U1',34,83);block('J3',299,83);block('J4',299,210);group('R3 R4 R5 R6 R7 R8 R9 SW1 SW2 C5 C6 C7',560,106)
  zh(34,470,'按住 BOOT，点按 RESET，再松开 BOOT。模组天线靠板边。底部接地焊盘必须接地。')
  zh(34,493,'两个排针只接 3.3 V 逻辑。UART 使用主控视角，I²C 与加速度计共享。不得外部反供。')
 else:
  block('U3',34,83);block('U4',299,83);block('J2',299,236);group('R10 R11 C8 C9 C10 C11 C12 C13 C14 E1',560,103)
  zh(34,442,'J2 是本板定义的显示接口。仅匹配带背光限流或驱动的 3.3 V 模块。禁止直连裸屏 LED。')
  zh(34,466,'E1 置于外壳头顶，远离天线及开关节点。C11 首版不装。加速度计地址 0x18。')
 zh(34,562,'泡泡  /  功能连接图    同名网络跨页相连。器件框内为引脚号和网络名。封装未冻结，不可直接生产。')
 txt(768,563,f'{i} / 3');c.showPage()
c.save()
print('refs',len(parts),'nets',len(nets))
subprocess.run([sys.executable,'review.py',str(net)],check=True)
