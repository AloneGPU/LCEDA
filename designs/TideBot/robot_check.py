from pathlib import Path
import json, re, csv

import argparse
ap=argparse.ArgumentParser(description='Read-only robot S3-RA audit. Supply a current LCEDA export.')
ap.add_argument('audit',type=Path,help='JSON from sch_Drc.check + sch_Netlist.getNetlist(Protel2)')
ap.add_argument('--capture',type=Path,help='Optional matching workbench capture')
args=ap.parse_args()
v=json.loads(args.audit.read_text(encoding='utf-8-sig'))
v=v.get('value',v)
s=v['net'].replace('\r','')
root=Path(__file__).resolve().parent
# Base expected pins from original plans (excluding replaced U1, R4, R6, U2, C1, L1, U3, J2)
skip_prefixes = ('U1-', 'R4-', 'R6-', 'U2-', 'C1-', 'L1-', 'U3-', 'J2-')
expected = {
    k: n
    for i in range(3)
    for k, n, l in json.load(open(root / 'evidence/robot' / f'plan{i}.json'))
    if n != 'NC' and not k.startswith(skip_prefixes)
}

# Page 01 updates: D1 USBLC6-2SC6, U2 SY8089AAAC, L1 SWPA4020S2R2NT, R12 100k, R13 22k
expected.update({
    'D1-1': 'D+', 'D1-2': 'GND', 'D1-3': 'D-', 'D1-4': 'D-', 'D1-5': 'VBUS', 'D1-6': 'D+',
    'U2-1': 'VIN5', 'U2-2': 'GND', 'U2-3': 'SW', 'U2-4': 'VIN5', 'U2-5': 'FB_3V3',
    'L1-1': 'SW', 'L1-2': '3V3',
    'R12-1': '3V3', 'R12-2': 'FB_3V3',
    'R13-1': 'FB_3V3', 'R13-2': 'GND',
})

# Page 02 updates: ESP32-S3-WROOM-1-N16R8 + IO8 (pin 12) -> LCD_BLK
expected.update({
    'U1-' + str(k): val
    for k, val in {
        '1': 'GND', '2': '3V3', '3': 'EN', '4': 'I2C_SDA', '5': 'I2C_SCL',
        '12': 'LCD_BLK',
        '13': 'USB_DM', '14': 'USB_DP',
        '17': 'LCD_DC', '18': 'LCD_CS', '19': 'SPI_MOSI', '20': 'SPI_SCK', '21': 'LCD_RST',
        '22': 'TOUCH', '27': 'BOOT', '36': 'UART_RX', '37': 'UART_TX',
        '40': 'GND', '41': 'GND',
    }.items()
})

# Page 03 updates: U3 SC7A20HTR (LGA-12, Pin 4 tied to GND per Silan datasheet!) & J2 real 1.54" ST7789 silkscreen order
expected.update({
    'U3-1': 'GND', 'U3-2': 'I2C_SDA', 'U3-3': '3V3', 'U3-4': 'GND',
    'U3-7': '3V3', 'U3-8': 'GND', 'U3-9': 'GND', 'U3-10': '3V3', 'U3-12': 'I2C_SCL',
    'J2-1': 'GND', 'J2-2': '3V3', 'J2-3': 'SPI_SCK', 'J2-4': 'SPI_MOSI',
    'J2-5': 'LCD_RST', 'J2-6': 'LCD_DC', 'J2-7': 'LCD_CS', 'J2-8': 'LCD_BLK',
})

# S3-RA power path, USB UART and analog front end. Each list follows pin order.
def define(ref, nets):
    for pin,name in enumerate(nets.split(),1):
        expected[f'{ref}-{pin}']=name
for ref, nets in {
    'U2':'VSYS GND SW VSYS FB_3V3','C2':'VSYS GND',
    'J6':'VBAT GND GND GND','U6':'CHG_LED GND VBAT VIN5 CHG_PROG',
    'R20':'CHG_PROG GND','R21':'VIN5 CHG_LED_A','LED1':'CHG_LED_A CHG_LED',
    'C19':'VIN5 GND','C20':'VBAT GND','D2':'VSYS VIN5','Q1':'VIN5 VSYS VBAT',
    'R19':'VIN5 GND','R22':'VBAT BAT_ADC','R23':'BAT_ADC GND','C21':'BAT_ADC GND',
    'U7':'CH340_DP CH340_DM GND NC 3V3 CH340_TXD CH340_RXD 3V3',
    'R24':'CH340_TXD UART_RX','R25':'CH340_RXD UART_TX','C22':'3V3 GND',
    'J7':'GND CH340_DM CH340_DP DBG_5V', 'U8':'GND OR_5V VBUS GND GND DBG_5V OR_5V NC', 'C23':'VBUS GND','C24':'DBG_5V GND','C25':'OR_5V GND','F1':'OR_5V VIN5',
    'U5':'MIC_VREF GND MIC_INV MIC_ADC 3V3','J5':'MIC_RAW GND',
    'R14':'3V3 MIC_RAW','C16':'MIC_RAW MIC_AC','R15':'MIC_AC MIC_INV',
    'R16':'MIC_INV MIC_ADC','C18':'MIC_INV MIC_ADC','C15':'3V3 GND',
    'R17':'3V3 MIC_VREF','R18':'MIC_VREF GND','C17':'MIC_VREF GND'
}.items():define(ref,nets)
expected.update({'U1-6':'MIC_ADC','U1-7':'BAT_ADC'})
expected={k:v for k,v in expected.items() if v!='NC'}

actual = {}
for block in re.findall(r'^\(\n(.+?)\n\)$', s, re.M | re.S):
    n, *pins = block.splitlines()
    for row in pins:
        pin = row.split()[0]
        if pin in actual: raise ValueError(f'duplicate pin {pin}')
        actual[pin] = n.strip()

diff = [(k, expected.get(k), actual.get(k)) for k in sorted(set(expected) | set(actual)) if expected.get(k) != actual.get(k)]

fields = ['DESIGNATOR', 'PARTTYPE', 'Supplier Part', 'Manufacturer Part', 'FOOTPRINT', 'Add into BOM']
parts = []
for b in s.split('\n[\n')[1:]:
    a = b.split('\n]')[0].splitlines()
    parts.append([a[a.index(k) + 1] if k in a else '' for k in fields])

print(f"Parts {len(parts)}, nets {len(set(actual.values()))}, pins {len(actual)}, differences {len(diff)}")
bad=[]
if len(parts)!=71 or len(set(actual.values()))!=43 or diff:bad.append(('Netlist',diff))
if args.capture:
    cap=json.loads(args.capture.read_text(encoding='utf-8-sig'))
    pcb=cap.get('project',cap)['pcb']
    pads={f"{c['designator']}-{p['number']}":p['net'] for c in pcb['footprints'] for p in c['pads'] if p.get('net')}
    mismatch=sorted(actual.items()^pads.items())
    print('PCB assigned pads',len(pads),'mismatches',len(mismatch))
    if mismatch:bad.append(('PCB',mismatch))
if v['drc']!=[]:bad.append(('ERC',v['drc']))
required_lcsc = {
    'U1': 'C2913202',
    'U2': 'C78988',
    'U3': 'C19274408',
    'D1': 'C2687116',
    'L1': 'C305171',
    'R12': 'C25803',
    'R13': 'C31850',
}
required_lcsc.update({'J2':'C54876673','J3':'C492412','J4':'C492412','J5':'C492410','J6':'C189893','U8':'C3235556','C23':'C15849','C24':'C15849','C25':'C15849','J7':'C492412','U6':'C32574','U7':'C2977777'})
for des,lcsc in required_lcsc.items():
    if not any(r[0]==des and r[2]==lcsc for r in parts):bad.append(('Supplier mismatch',des,lcsc))
if bad:raise SystemExit(str(bad))
print('Schematic checks passed. Run native PCB DRC and a physical check separately.')
