"""CoreS3 logical signal subset derived from official PinMap, no PCB layout."""
import pathlib,json,subprocess,sys
sys.stdout.reconfigure(encoding='utf-8')
base=pathlib.Path(__file__).resolve().parent
nets={'I2C_SYS_SDA':'MCU-G12 TOUCH-SDA IMU-SDA','I2C_SYS_SCL':'MCU-G11 TOUCH-SCL IMU-SCL','SPI_LCD_MOSI':'MCU-G37 LCD-MOSI','SPI_LCD_SCK':'MCU-G36 LCD-SCK','LCD_CS':'MCU-G3 LCD-CS','LCD_DC':'MCU-G35 LCD-DC'}
chips={'MCU':'ESP32-S3','TOUCH':'FT6336U','IMU':'BMI270','LCD':'ILI9342'}
net=base/'CoreS3-interfaces.net'
if len(sys.argv)>1:net=pathlib.Path(sys.argv[1])
else:net.write_text(''.join(f'[\nDESIGNATOR\n{k}\nPARTTYPE\n{v}\n]\n' for k,v in chips.items())+''.join('(\n'+k+'\n'+'\n'.join(v.split())+'\n)\n' for k,v in nets.items()),encoding='utf8')
p=subprocess.Popen(['node','mcp/lceda-mcp-server.mjs'],cwd=base.parents[1],stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding='utf8')
def send(m,params,i=None):
 msg=dict(jsonrpc='2.0',method=m,params=params)
 if i:msg['id']=i
 p.stdin.write(json.dumps(msg)+'\n');p.stdin.flush()
 if i:
  while True:
   res=json.loads(p.stdout.readline())
   if res.get('id')==i:return res['result']
send('initialize',dict(protocolVersion='2024-11-05',capabilities={},clientInfo=dict(name='TideBot',version='1')),1)
send('notifications/initialized',{})
for i,name in enumerate(['lceda_analyze_topology','lceda_audit_codesign'],2):
 result=json.loads(send('tools/call',{'name':name,'arguments':{'filePath':str(net)}},i)['content'][0]['text'])
 (base/'evidence'/f'{net.stem}-{name}.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
 print(name,result.get('ok'),result.get('source'),result.get('topology',{}).get('buses'),[x['code'] for x in result.get('findings',[])])
p.stdin.close();p.wait(timeout=8)

