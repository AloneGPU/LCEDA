"""Publish only an explicitly approved R21 snapshot. Never stage root deletions."""
import argparse, os, json, hashlib, subprocess, re, tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
GIT=ROOT/'.cache/github-sync-r21/.git'
URL='https://github.com/AloneGPU/LCEDA.git'
QUEUE=ROOT/'.cache/r21-release.json'
BRANCH='refs/heads/main'
def git(*args,env=None):
    return subprocess.check_output(['git','--git-dir='+str(GIT),'--work-tree='+str(ROOT),*args],
        env=env,cwd=ROOT,timeout=120).decode('utf8').strip()
def remote():
    assert git('remote','get-url','origin')==git('remote','get-url','--push','origin')==URL
    return git('ls-remote','origin',BRANCH).split()[0]
def validate(paths):
    for name,sha in paths.items():
        if not re.fullmatch(r'(?:src/lib/(?:schematicPinGuard|topologyAnalyzer)\.ts|scripts/schematic/[\w.-]+\.(?:py|mjs|json)|docs/R21-[A-Z0-9-]+\.md|scripts/sync-r21\.py)',name,re.ASCII):
            raise ValueError(name)
        f=ROOT/name
        assert f.resolve()==f and f.is_file() and not f.is_symlink()
        data=f.read_bytes()
        assert hashlib.sha256(data).hexdigest()==sha and len(data)<250000
        text=data.decode('utf-8-sig')
        if re.search(r'(?i)\b[a-z]:[\\/]|github_pat_[a-z0-9]|gh[pousr]_[a-z0-9]{15}|-{5}BEGIN .{0,20}PRIVATE KEY|https?://[^/\s]+:[^/\s]+@|(?:password|api_key|token|secret)\s*=\s*["\x27][^"\x27]{8}',text):
            raise ValueError('Check private content in '+name)
        if name.endswith('.py'):compile(text,name,'exec')
        if name.endswith('.json'):json.loads(text)
        if name.endswith('.mjs'):subprocess.run(['node','--check',str(f)],check=True)
def main(push):
    if not __debug__:raise RuntimeError('Do not disable assertions')
    os.environ['GIT_TERMINAL_PROMPT']='0'
    if not QUEUE.exists():return print('No approved snapshot')
    q=json.loads(QUEUE.read_bytes())
    paths=q['files']
    assert q['stage']=='reviewed' and paths
    validate(paths)
    assert git('symbolic-ref','HEAD')==BRANCH
    assert not git('diff','--cached','--name-only')
    head=git('rev-parse','HEAD')
    origin=remote()
    if head!=origin:
        assert q.get('pending')==head and q['base']==origin and git('rev-parse',head+'^')==origin
        assert set(git('diff','--name-only',origin,head).splitlines())<=set(paths)
        assert not git('diff','--name-only',head,'--',*paths)
    else:
        with tempfile.TemporaryDirectory(dir=ROOT/'.cache') as tmp:
            env=dict(os.environ,GIT_INDEX_FILE=str(Path(tmp)/'index'))
            git('read-tree',head,env=env)
            git('add','--',*paths,env=env)
            changed=git('diff','--cached','--name-only',env=env).splitlines()
            if not changed:return print('Already synchronized',head)
            assert q['base']==head and set(changed)<=set(paths)
            assert not git('diff','--cached','--name-only','--diff-filter=D',env=env)
            validate(paths)
            print('Validated',len(changed),'files')
            if not push:return
            assert remote()==head and git('rev-parse','HEAD')==head
            assert not git('diff','--cached','--name-only')
            tree=git('write-tree',env=env)
            commit=git('commit-tree',tree,'-p',head,'-m','R21: schematic training, device evidence and verified offline reports')
            q['pending']=commit
            QUEUE.write_text(json.dumps(q,indent=2))
            git('update-ref',BRANCH,commit,head)
            git('read-tree',commit)
            head=commit
    if push:
        git('push','origin',head+':'+BRANCH)
        assert remote()==head
        print('Verified',head)
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--push',action='store_true')
    main(parser.parse_args().push)
