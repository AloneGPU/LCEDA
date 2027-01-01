"""Read firmware intent before accessing the corresponding EDA export. Offline only."""
import re,sys,hashlib,json
from pathlib import Path
project=Path('designs/TideBot')
out=Path('.cache')/sys.argv[1]
assert re.fullmatch('r21-gfw[0-9]+',out.name)
out.mkdir()
cpp=project/'src/robot.cpp'
source=cpp.read_text('utf8')
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def intent(src):
    block=re.search(r'#ifdef TIDE_S3\s+constexpr int ([^;]+);',src)[1]
    values={k:int(v,0) for k,v in re.findall(r'(\w+)=(0x[0-9A-Fa-f]+|\d+)',block)}
    roles={}
    def add(name,pin,direction,origin):
        assert pin not in {r['gpio'] for r in roles.values()}
        roles[name]=dict(gpio=pin,direction=direction,source=origin)
    # Only declarations demonstrably used in the selected build.
    for name,mode in re.findall(r'pinMode\((\w+),(INPUT|OUTPUT)\)',src):
        if name not in ('CS','DC','RST','BLK','PAD'):continue
        if name=='PAD':assert 'digitalRead(PAD)' in src
        else:assert 'digitalWrite('+name+',' in src
        add('TOUCH' if name=='PAD' else 'LCD_'+name,values[name],mode,name)
    spi=re.search(r'SPI.begin\((\w+),-1,(\w+),-1\)',src)
    add('SPI_SCK',values[spi[1]],'OUTPUT',spi[1])
    add('SPI_MOSI',values[spi[2]],'OUTPUT',spi[2])
    i2c=re.search(r'Wire.begin\((\d+),(\d+),(\d+)\)',src)
    for i,k in enumerate(['I2C_SDA','I2C_SCL'],1):add(k,int(i2c[i]),'I2C',i2c[0])
    return roles
spec=intent(source)
assert len(spec)==9
(out/'intent.json').write_text(json.dumps(dict(firmware=sha(cpp),spec=spec),indent=1),'utf8')
path=project/'evidence/repair-1230/finalsch.json'
data=json.loads(path.read_bytes())
assert data['ok']
actual={}; report=[]
for line in data['value']['net'].splitlines():
    if line.strip()=='(':net=None
    elif line.strip() and 'net' in locals():
        if net is None:net=line.strip()
        pin=re.match(r'(\w+)-(\d+) ESP32-S3-WROOM-1-N16R8-IO(\d+)\s',line)
        if pin:
            gpio=int(pin[3])
            assert gpio not in actual
            actual[gpio]={'ref':pin[1],'number':pin[2],'net':net}
for name,goal in spec.items():
    evidence=actual.get(goal['gpio'])
    report.append(dict(function=name,**goal,evidence=evidence,match=bool(evidence and evidence['net']==name)))
(out/'check.json').write_text(json.dumps(dict(netlist=sha(path),checks=report,canWrite=False),indent=1),'utf8')
print('Firmware/netlist',sum(r['match'] for r in report),'/',len(report))
for r in report:
    if not r['match']:print(r)
