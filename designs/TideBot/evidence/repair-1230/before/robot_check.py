from pathlib import Path
import json, re, csv

p = Path('evidence/s3-v2')
v = json.load(open(p / 'audit.json', encoding='utf-8-sig'))['value']
s = v['net'].replace('\r', '')
Path('robot.net').write_text(s, encoding='utf8')

# Base expected pins from original plans (excluding replaced U1, R4, R6, U2, C1, L1, U3, J2)
skip_prefixes = ('U1-', 'R4-', 'R6-', 'U2-', 'C1-', 'L1-', 'U3-', 'J2-')
expected = {
    k: n
    for i in range(3)
    for k, n, l in json.load(open(Path('evidence/robot') / f'plan{i}.json'))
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

actual = {}
for block in re.findall(r'^\(\n(.+?)\n\)$', s, re.M | re.S):
    n, *pins = block.splitlines()
    for row in pins:
        pin = row.split()[0]
        assert pin not in actual, f'duplicate pin {pin}'
        actual[pin] = n.strip()

diff = [(k, expected.get(k), actual.get(k)) for k in sorted(set(expected) | set(actual)) if expected.get(k) != actual.get(k)]

fields = ['DESIGNATOR', 'PARTTYPE', 'Supplier Part', 'Manufacturer Part', 'FOOTPRINT', 'Add into BOM']
parts = []
for b in s.split('\n[\n')[1:]:
    a = b.split('\n]')[0].splitlines()
    parts.append([a[a.index(k) + 1] if k in a else '' for k in fields])

with open('robot-BOM.csv', 'w', encoding='utf-8-sig', newline='') as f:
    w = csv.writer(f)
    w.writerow(fields)
    w.writerows(parts)

print(f'PARTS={len(parts)} NETS={len(set(actual.values()))} PINS={len(actual)} DIFF={len(diff)} DRC={v["drc"]}')
if diff:
    print('DIFF:', diff)
print('KEY PARTS:', [r[:4] for r in parts if r[0] in ('U1', 'U2', 'U3', 'D1', 'L1', 'R12', 'R13', 'J2', 'C11')])

assert len(parts) == 38, f'expected 38 parts, got {len(parts)}'
assert not diff, f'netlist diff: {diff}'
assert not v['drc'], f'ERC not empty: {v["drc"]}'

required_lcsc = {
    'U1': 'C2913202',
    'U2': 'C78988',
    'U3': 'C19274408',
    'D1': 'C2687116',
    'L1': 'C305171',
    'R12': 'C25803',
    'R13': 'C31850',
}
for des, lcsc in required_lcsc.items():
    assert any(r[0] == des and r[2] == lcsc for r in parts), f'missing {des}={lcsc}'
print('ALL S3-V2 ASSERTIONS PASSED!')
