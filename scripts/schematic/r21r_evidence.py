"""Verify device sheets against curated minimum signatures before using new profiles."""
import hashlib,json
from pathlib import Path
from r21r_quality import KB,D
from r21r_datasheets import profiles
LINKS={'C1518762':'tps63900','C49851':'ina226','C473364':'tlv733p',
       'C191884':'tps54202','C90964':'drv8701','C485810':'iso7741',
       'C353162':'pca9306','C2866570':'amc1311-q1'}
def verify():
    evidence=json.loads((D/'pin-evidence.json').read_bytes())
    out={}
    for part,family in LINKS.items():
        sheet=evidence[family]
        pdf=D/'pdf'/(family+'.pdf')
        if hashlib.sha256(pdf.read_bytes()).hexdigest()!=sheet['sha']:raise ValueError(pdf)
        pins=KB[part][2]
        approved={}
        for k,name in pins.items():
            record=sheet['pins'].get(k)
            if not record:raise ValueError((part,k,'no evidence'))
            label=record['label']
            if part=='C49851':label={'IN+':'VIN+','VS':'VS+'}.get(label,label)
            if label!=name:raise ValueError((part,k,label,name))
            approved[k]=record['page']
        out[part]=dict(family=family,confirmed=approved,unresolved=sheet['unresolved'],
                       extracted=len(sheet['pins']),expected=profiles[family][1])
    (D/'knowledge-audit.json').write_text(json.dumps(out,indent=2))
    print('verified selected pins',sum(len(x['confirmed']) for x in out.values()))
if __name__=='__main__':verify()
