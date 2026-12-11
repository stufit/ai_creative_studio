"""Static design check; not a runtime integration test."""
from pathlib import Path
from copy import deepcopy
import json,csv
from jsonschema import Draft202012Validator
P=Path(__file__).resolve().parent
def read(n): return json.loads((P/n).read_text())
validators={}
for name in ['project','script','product']:
    s=read(name+'.schema.json');Draft202012Validator.check_schema(s);validators[name]=Draft202012Validator(s)
examples=read('project.examples.json')
for name,x in examples.items(): validators['project'].validate(x)
for name in ['script','product']: validators[name].validate(read(name+'.example.json'))
def rejected(base,mutate):
    x=deepcopy(examples[base]);mutate(x);assert not validators['project'].is_valid(x),x
rejected('affiliate_ugc',lambda x:x['input'].pop('affiliateLinkId'))
rejected('affiliate_ugc',lambda x:x['input'].pop('offerSnapshotId'))
rejected('entertainment_dance',lambda x:x.update(allowCloudFallback=True))
rejected('own_product',lambda x:x.update(autoPublish=True))
rejected('client_dance',lambda x:x['input'].pop('motionAssetId'))
rejected('client_dance',lambda x:x['input'].pop('clientId'))
rejected('entertainment_drama',lambda x:x['input'].update(productId='test'))
rejected('own_product',lambda x:x['input'].pop('productVersionId'))
rejected('affiliate_ugc',lambda x:x['input'].pop('presenterType'))
rejected('own_product',lambda x:x.update(engine='STORY'))
s=read('script.example.json'); t=0; seen=set()
for scene in s['scenes']:
    assert scene['startMs']==t and scene['sceneId'] not in seen
    seen.add(scene['sceneId']);t+=scene['durationMs']
assert t==s['durationMs']==examples['own_product']['durationSec']*1000
nodes=read('workflow-template.example.json')['nodes'];seen=set()
for n in nodes:
    assert n['key'] not in seen and set(n['dependsOn'])<=seen,n
    seen.add(n['key'])
reg=read('model-registry.example.json');keys={x['key'] for x in reg['models']}
assert len(keys)==len(reg['models']) and all(not x['enabled'] for x in reg['models'])
# Check actual registry routing references, regardless of nested grouping.
def leaves(x):
    if isinstance(x,dict):
        for v in x.values():yield from leaves(v)
    elif isinstance(x,list):
        for v in x:yield from leaves(v)
    elif isinstance(x,str):yield x
for v in leaves(reg['routingCandidates']):
    assert v in keys,('unknown route reference',v)
with (P/'model-pricing.csv').open(encoding='utf-8-sig',newline='') as f: prices=list(csv.DictReader(f))
print(f'PASS: 3 schemas, {len(examples)} project examples, 2 additional examples, 10 invalid cases, {len(nodes)} DAG nodes, {len(keys)} disabled models, {len(prices)} price rows.')
