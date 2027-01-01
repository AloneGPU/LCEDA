"""T2m precommitted scoring on fresh projects and same-task replay on history."""
from r21m_model import *
import r21m_data as data
from r21m_data import put,sha
import sys,traceback
from r21k_logic import parts,peer_contract,solve
def freeze():
    files=[Path(__file__),base/'manifest.json',base/'models.json',base/'train.json',base/'test.json',root/'r21l/models.json']
    files+=[Path(__file__).with_name(f) for f in ['r21m_data.py','r21m_ep.py','r21m_model.py','r21l_model.py','r21j_assign.py','r21k_logic.py','r21g.py','r21h_shared.py','build-pin-tasks.mjs','build-pin-guard.mjs']]
    for f,hsh in read(root/'r21j/blind-batch2/freeze.json')['hashes'].items():assert sha(Path(f))==hsh
    assert sha(base/'models.json')==read(base/'manifest.json')['modelHash']
    projects=read(base/'test.json')
    owners=[x['slug'].lower().split('/')[0] for x in projects+read(base/'train.json')]
    assert len(owners)==len(set(owners))
    return dict(hashes={str(f):sha(f) for f in files},projects=projects,primary='m',prior='k',weight=.25,metric='exact set, include abstentions, unique endpoints, all first files, no tuning')
def evaluate(i,prior,folder):
    items,syms=sample(i,prior)
    if not items:return
    def calc(file,fn,ts=items):return r.logits(read(root/file),ts,fn)
    a,w=read(b.fit/'selection.json')['selected']['weights']
    z=(calc('r21-transfer1/compact-members.json',b.x.compact)+calc('r21-transfer1/context-members.json',b.v.contextual))*(1-a)/2+a*calc('r21-gfit/intent-models.json',r.features)
    z=(1-w)*z+w*r.joint(items,z)
    mask=[h.numeric(t) and len(t['numbers'])>=8 for t in items]
    if any(mask):z[np.repeat(mask,[len(t['numbers']) for t in items])]=calc('r21-hbus/numeric.json',h.features,[t for t,m in zip(items,mask) if m])
    groups={k:jt.contract_terminal_groups(v[0]) for k,v in syms.items() if len(v)==1}
    tab=parts(syms)
    rr=jt.make_rows(items,z)
    for row in rr:
        row.pop('truth')
        row['peers']=peer_contract(row['scope'],row.pop('origin'),tab)
    updated=group_map(syms)
    nn=scores(items,updated,read(base/'models.json'))
    preds=dict(k=solve(rr,groups,tab,2),l=l.constrained(items,calc('r21l/models.json',l.features),groups,syms,.5),
        grouped=inference(items,updated,syms,z),m=inference(items,updated,syms,z*.75+nn*.25))
    cases=[]
    for j,t in enumerate(items):
        cases.append(dict(pcb=t['pcb'],target=t['target'],origin=t['origin'],gold=sorted(t['numbers'][n] for n in t['truth']),**{m:sorted(p[j] or []) for m,p in preds.items()}))
    put(folder/f'{i}-scores.json',cases)
    print(i,len(cases),*[sum(t[k]==t['gold'] for t in cases) for k in preds],flush=True)
if __name__=='__main__':
    mode=sys.argv[1]
    if mode=='freeze':put(base/'lock.json',freeze());sys.exit()
    assert read(base/'lock.json')==freeze()
    if mode=='get':data.ingest('test');sys.exit()
    if mode=='history':
        folder=base/'history';folder.mkdir(exist_ok=True)
        prior=prior_to(1)
        for i in [*range(1,29),423,*range(29,38),*range(501,508),*range(521,527),601,*range(701,735)]:
            f=root/f'r21-blind{i}/blind.jsonl'
            if (root/'r21l'/('historical' if i<700 else 'batchA')/f'{i}-scores.json').exists():evaluate(i,prior,folder)
            elif f.exists():prior.update(map(sig,b.g.rows(f)))
    elif mode=='test':
        folder=base/'test'
        prior=prior_to(901)
        for i,state in read(folder/'states.json').items():
            f=root/f'r21-blind{i}/blind.jsonl'
            if state=='ready':
                try:evaluate(int(i),prior,folder)
                except Exception:(folder/f'{i}-score-error.txt').write_text(traceback.format_exc(),'utf8')
            if f.exists():prior.update(map(sig,b.g.rows(f)))

