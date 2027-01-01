"""Second cohort only. Preserve the first cohort's frozen model, scoring code and filtering."""
import r21g_blind as b
import sys,json
assert b.freeze()==b.v.load(b.lock)
b.projects.extend([
 ('FrankYanhanSun/ESP32_Expanded_Board','482db6be7cbca6bfe777f6a95dc55f1275dcaf09'),
 ('qingwa2009/MyBLEGamepad','59283daed0c84a6951a94b985b497374a9c8c7ea'),
 ('MX-Liu/Bio-impedance-sensing-board','071a21004f3a5a6a8ea20894e58359aaea0fe9eb'),
 ('bosong-g/ESP32-MultiSensor-WebServer','84c17b390219f7b8eaba1acda599e6ef1db9ed9e'),
 ('ZexinLiang/Logistics-handling-robot','2109220352d2ec1308f222a13a449bf95a9e57df')])
b.lock=b.fit/'freeze-additional.json'
f=b.freeze()
f['hashes'][__file__]=b.sha(b.Path(__file__))
if sys.argv[4]=='freeze':
    with b.lock.open('x',encoding='utf8') as file:json.dump(f,file,indent=1)
else:
    assert f==b.v.load(b.lock)
    i=int(sys.argv[5])
    assert 16<=i<=20
    if sys.argv[4]=='fetch':b.fetch(i)
    elif sys.argv[4]=='score':b.score(i)
    else:raise ValueError(sys.argv[4])
