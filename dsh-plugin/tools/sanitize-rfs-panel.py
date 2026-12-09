from pathlib import Path
import json,re,zipfile,io
roots=[Path('test-results/rfs-failure-panel-20261208'),Path('test-results/rfs-failure-return-20261208'),Path('test-results/deployment-attempts-20261208'),Path('test-results/password-input-20261208'),Path('playwright-report'),*Path('test-results').glob('final-20261208*'),*Path('.').glob('playwright-final-20261208*')]
secrets={'1234','incorrect-password'}
sensitive=re.compile(r'^(panelToken|authorization|cookie|set-cookie|x-aiwb-token|access_token|refresh_token|password|secret|token)$',re.I)
items=[]
def collect(v):
 if isinstance(v,str):
  secrets.update(re.findall(r'Aa9![a-f0-9]{20}',v))
  if v.lstrip().startswith(('{','[')):
   try: collect(json.loads(v))
   except (ValueError,RecursionError): pass
 elif isinstance(v,dict):
  if sensitive.match(str(v.get('name',''))) and isinstance(v.get('value'),str):secrets.add(v['value'])
  if re.search('password|secret',str(v.get('key','')),re.I) and isinstance(v.get('value'),str):secrets.add(v['value'])
  for k,x in v.items():
   if sensitive.match(k) and isinstance(x,str):secrets.add(x)
   collect(x)
 elif isinstance(v,list):
  for x in v:collect(x)
def decode(b):
 if b'\0' in b:return None
 try:return b.decode('utf-8')
 except UnicodeDecodeError:return None
for root in roots:
 for p in root.rglob('*'):
  if not p.is_file():continue
  if p.suffix=='.zip':
   with zipfile.ZipFile(p) as z:parts=[(i,z.read(i)) for i in z.infolist()]
   items.append((p,parts))
  elif p.suffix in ['.json','.jsonl','.html','.md','.trace','.network','.tap']:items.append((p,[(None,p.read_bytes())]))
for p,parts in items:
 for _,b in parts:
  t=decode(b)
  if t is None:continue
  collect(t)
  for line in t.splitlines():
   try:collect(json.loads(line))
   except (ValueError,RecursionError):pass
values=sorted((s for s in secrets if len(s)>=4 and '[REDACTED]' not in s),key=len,reverse=True)
changed=0
for p,parts in items:
 out=[]
 for info,b in parts:
  t=decode(b)
  if t is not None:
   old=t
   for s in values:t=t.replace(s,'[REDACTED]')
   if old!=t:changed+=1;b=t.encode()
  out.append((info,b))
 if p.suffix=='.zip':
  stream=io.BytesIO()
  with zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as z:
   for info,b in out:z.writestr(info.filename,b)
  with zipfile.ZipFile(io.BytesIO(stream.getvalue())) as z:
   if z.testzip() is not None:raise RuntimeError('ZIP validation failed')
  p.write_bytes(stream.getvalue())
 else:p.write_bytes(out[0][1])
Path('test-results/rfs-panel-redaction.json').write_text(json.dumps({'files':len(items),'redactedTextEntries':changed,'zipValidation':'PASS'},indent=2))
print('Evidence redacted and ZIP verified:',len(items),'files;',changed,'text entries')
