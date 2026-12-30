"""PCB1 profile. Read only the live capture supplied on the command line."""
import sys,json,re,hashlib
from pathlib import Path
def read(f):return json.loads(Path(f).read_text(encoding='utf-8-sig'))
def load(f):
 b=read(f)['value'];assert b['document']=='ec8843745c58cc3c' and b['project']=='551aeb8d1a0a470ab1afca6a5529ac94'
 assert [l['id'] for l in b['stack']['copper']]==[1,15,16,2] and b['stack']['count']==4
 assert b['regions']==5 and not any(b[k]for k in ('pours','fills','copper','vias'))
 assert len(b['pads'])==1030
 return b
# Never include contact pads, optional snubbers, pump power/logic or their common rail branches.
def held(p):
 n=p['net'];r=p.get('ref','')
 return bool(re.match(r'^(COM[1-4]$|NO[1-4]$|RC[1-4]$|HG_|SPRAY|S_FILT|5V_SPRAY|GATE_DRV|LED_28|T_|WINDOW)',n) or r in
 'J13 J24 F6 F5 FB6 FB7 Q3 D27 D28 C37 C38 C143 C144 C145 C146 C162 C163 R53 R54 R55 R56 R57 R66 R67 R108 R109 R110 R149 R150 R151 R152 R153 R154 U14 U15 U19 U20 U21 U28'.split())
def mode(n):
 if n in ['GND','3V3_D']:return 1
 if n in ['VBAT','BAT_F','PACK','BAT_BUS','B_SRC','SW_5','SW_3V3','5V_STAR','5V_RAW','5V_K230','5V_SYS','5V_LTE','K_F','K_IN']:return 2
 if n.endswith(('_DM','_DP')) or n in ['XIN','XOUT','BST_5','FB_5']:return 3
 return 0
if __name__=='__main__':
 b=load(sys.argv[1]);pads=b['pads']
 nets=sorted(set(p['net']for p in pads if p['net'] and not held(p)))
 # Board-specific non-plated features inside J1, J5, J6, J23 footprints.
 # Native pad enumeration does not include these layer-12 circular fills.
 geometry=hashlib.sha256(json.dumps(sorted(pads,key=lambda p:str(p)),sort_keys=True).encode()).hexdigest()
 if geometry!='b50dde122e2b81ecd64d2d37deeb75f6dce11af476dcbefdd318e392058b0062':
  raise ValueError("Different placement. Extract footprint slots again before solving.")
 slots=[(6.0906,47.1001,.6),(6.0906,52.8999,.6),(97.34,18.0349,1.1),(97.34,29.5349,1.1),(4.8699,32.05,1),(4.8699,24.05,1)]
 print(len(nets),len(pads)+len(slots))
 for n in nets:print(n,mode(n))
 for p in pads:
  x,y=(p['x']-20)*.0254,(-p['y']-10)*.0254;w,h=p['width']*.0254,p['height']*.0254
  assert p['layer'] in (1,2,12) and w>0 and h>0
  i=nets.index(p['net'])+1 if p['net'] and not held(p) else 0
  print(i,p['layer'],x,y,w,h,int(p['shape']=='circle'))


 # Increase radial margin from the pad rule to the slot rule.
 for x,y,d in slots:print(0,12,x,y,d+.30,d+.30,1)
