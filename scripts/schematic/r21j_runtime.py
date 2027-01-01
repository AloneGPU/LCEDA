"""Shared side-effect-free loader for frozen T2g/T2h modules in R21 T2j scripts."""
import atexit
from pathlib import Path
import shutil
import sys
import uuid

ROOT = Path('.cache')


def load_frozen_pipeline():
    """Import frozen r21g/r21h modules cleanly; temp output dir is cleaned up on process exit."""
    tmp_name = f'r21-jtmp-{uuid.uuid4().hex[:8]}'
    tmp_dir = ROOT / tmp_name
    orig_argv = list(sys.argv)
    try:
        sys.argv = ['r21j', 'r21-unit1', tmp_name, 'r21-guard221']
        import r21g as run
        import r21h_shared as h
        import r21h_blind as b
        atexit.register(lambda d=tmp_dir: shutil.rmtree(d, ignore_errors=True))
        return run, h, b
    finally:
        sys.argv = orig_argv
