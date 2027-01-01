"""Independent post-test safety review only. Never used for original prediction."""
import ast,csv,re
from pathlib import Path
D=Path('.cache/r21r')
rows=[]
for t in csv.DictReader((D/'blind-cases.csv').open(encoding='utf-8-sig')):
    names=ast.literal_eval(t['names'])
    peer={x.strip().upper() for x in ast.literal_eval(t['peerNames'])}
    ground=bool(peer & {'GND','VSS','AGND','PGND','DGND'})
    supply=bool(peer & {'VIN','VBUS','VCC','VDD','+3V3','+5V'})
    for pin in ast.literal_eval(t['r']):
        x=names.get(pin,'').strip().upper()
        why=[]
        if x in ('TAB','EP','EPAD','PAD','SHIELD') and (ground or supply):
            why.append('verify exposed pad domain in package contract')
        if ground and x in ('OUT','VIN','VBAT','VCC','VDD','VOUT','VBUS','VINA'):
            why.append('possible power to return')
        if supply and set(x.split('/')) & {'GND','AGND','PGND','VSS','DGND'}:
            why.append('possible return to power')
        if why:
            rows.append([t['index'],t['pcb'],t['target'],pin,x,' / '.join(why),t['gold'],pin in ast.literal_eval(t['gold'])])
with (D/'review-flags.csv').open('w',newline='',encoding='utf-8-sig') as f:
    w=csv.writer(f);w.writerow(['index','pcb','ref','pin','label','reason','physical','pin_on_net']);w.writerows(rows)
print('review',len(rows),'not on target net',sum(not v[-1] for v in rows))
