"""Real board #23, no training. Check driver intent independently of the archived pad nets."""
import json,subprocess,re,csv,hashlib
from pathlib import Path
from collections import defaultdict
root=Path('.cache')
src=root/'r21-blind23-input'
meta=json.loads((src/'manifest.jsonl').read_bytes())
assert hashlib.sha256((src/meta['fileName']).read_bytes()).hexdigest()==meta['sourceHash']
a=json.loads(next((root/'r21-blind23').glob('epro*.json')).read_bytes())
assert a['pages'][0]['source']['sourceHash']==meta['sourceHash']
def git(*args):
    return subprocess.check_output(['git','--git-dir=.cache/r21h-weimulong.git',*args]).decode('utf8','replace')
assert git('rev-parse','HEAD').strip()==meta['commit']
def read(file):return git('show',meta['commit']+':firmware/Core/'+file)
head=read('Inc/main.h')
drivers={k:read('Src/'+k+'.c') for k in ('adc','gpio','i2c','hrtim')}
cs={c['designator']:c for p in a['pages'] for c in p['components']}
assert cs['U4']['name']=='STM32F334C8T6' and 'startup_stm32f334x8.s' in git('ls-tree','-r','--name-only','HEAD')
pins={t['id']:t for t in a['pins']}
def pad(ref,p):
    key=ref+'.'+p['number']
    t=pins[key]
    assert t['state']=='match' and t['padNets']==[p['net']]==[t['net']]
    return key
contracts=[]
def add(gpio,role,driver,mode):
    p,=[p for p in cs['U4']['pins'] if p['name']==gpio]
    contracts.append([pad('U4',p),gpio,role,driver,mode,p['net']])
norm=lambda x:x.replace('_','').upper()
for name,number in re.findall(r'#define (\w+)_Pin GPIO_PIN_(\d+)',head):
    port=re.search('#define '+name+r'_GPIO_Port GPIO([A-Z])',head)[1]
    line='P'+port+number
    driver='adc' if name.startswith('ADC') else 'gpio'
    mode='ANALOG' if driver=='adc' else 'OUTPUT_PP' if name.startswith('LED') else 'INPUT'
    blocks=re.findall(r'GPIO_InitStruct.Pin\s*=\s*([^;]+);(.*?)HAL_GPIO_Init\(GPIO([A-Z]),',drivers[driver].replace(name+'_GPIO_Port','GPIO'+port),re.S)
    assert any(name+'_Pin' in fields.split('|') and 'GPIO_MODE_'+mode in block and bank==port for fields,block,bank in blocks)
    add(line,name,driver,mode)
    assert norm(contracts[-1][-1])==norm(name)
for driver in ('i2c','hrtim'):
    code=drivers[driver]
    for pin,role in sorted(set(re.findall(r'(P[AB]\d+)\s+-+>\s+(\w+)',code))):
        assert re.search('GPIO_PIN_'+pin[2:]+r'\b',code) and 'HAL_GPIO_Init(GPIO'+pin[1] in code
        if driver=='i2c':
            assert 'GPIO_MODE_AF_OD' in code
            add(pin,role,driver,'AF_OD')
            assert contracts[-1][-1]==role.replace('I2C1','I2C')
        else:
            add(pin,role,driver,'AF mapping only')
assert len({r[1] for r in contracts})==len(contracts)==16
ports=[]
buses=defaultdict(list)
for ref in ['H1','H2','U5','P1','P2','P3','P4']:
    for p in cs[ref]['pins']:
        k=pad(ref,p)
        ends=[line for _,line,_,_,_,net in contracts if net==p['net']]
        ports.append([k,cs[ref]['name'],p['name'],p['net'],','.join(ends),'board side only'])
        buses[ref,p['net']].append(k)
for role in ('SDA','SCL'):
    r,=[r for r in ports if r[0].startswith('U5.') and r[2]==role]
    assert r[3]=='I2C_'+role and r[4]
assert len(ports)==20
for name,header,rows in [('firmware','id,gpio,role,driver,mode,observedNet',contracts),('ports','id,module,pinName,net,verifiedGPIO,scope',ports)]:
    with (root/'r21i'/(name+'.csv')).open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f)
        w.writerow(header.split(',')+['commit','board'])
        for r in rows:w.writerow(r+[meta['commit'],meta['sourceHash']])
print(len(contracts),len(ports),[v for v in buses.values() if len(v)>1])


