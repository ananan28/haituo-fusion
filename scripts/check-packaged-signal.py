"""Probe the actual packaged Electron executable and app.asar, without any network or user profile."""
from pathlib import Path
import subprocess, sys, os
root=Path(__file__).resolve().parent.parent
if sys.platform=='darwin':
    bundle=root/'macos/out/海拓-darwin-arm64/海拓.app/Contents'
    exe=bundle/'MacOS/海拓'; app=bundle/'Resources/app.asar'
elif sys.platform=='win32':
    bundle=root/'windows/out/win-unpacked'
    exe=bundle/'海拓.exe';app=bundle/'resources/app.asar'
else: raise SystemExit('Run on a packaged target')
subprocess.run([str(exe), str(root/'scripts/signal-session-probe.cjs'),str(app)],env={**os.environ,'ELECTRON_RUN_AS_NODE':'1'},timeout=50,check=True)
