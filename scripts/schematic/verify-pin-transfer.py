"""Read saved weights and reproduce selected rankings with the second extraction."""
from importlib import import_module
import sys,re
x=import_module('train-pin-transfer')
v,m=x.v,x.m
assert re.fullmatch('r21-transfer[0-9]+',sys.argv[4])
source=v.src.parent/sys.argv[4]
report=v.load(source/'transfer-report.json')
for file in [v.src/'tasks-train.jsonl',v.src/'tasks-val.jsonl',x.g.store/'train.jsonl',x.g.store/'val.jsonl']:
    assert any(file.name==v.Path(k).name and m.sha(file)==h for k,h in report['hashes'].items())
selection=v.load(source/'selection.json')
assert selection['selected']['eligible']
train,_=x.g.dataset('train')
val,_=x.g.dataset('val')
known={t['signature'] for t in train}
for t in val:t['novel']=t['signature'] not in known
values={}
for label,fn in x.functions.items():
    m.features=fn
    weights=source/(label+'-members.json')
    assert m.sha(weights)==report['hashes'][str(weights)]
    models=v.load(weights)
    assert [a['seed'] for a in models]==selection['seeds']
    values[label]=v.np.mean([m.predict_scores(a,val) for a in models],axis=0)
assert list(x.functions)==selection['order']
records=x.evaluate(val,values,models[0],selection['selected']['weights'])
assert records==v.load(source/'selected-validation.json')
assert x.metrics(records)==report['metrics']['selected']
v.save('reproduced.json',x.metrics(records))
print('Verified',len(records),'records')

