# Original 1.6.9 shell + Signal Desktop 8.37.0 candidate

The installer is built **from the staged adapted application**. Do not run the donor's build entry point after assembly: it prepares an entirely different product. The separate artifact version is 1.8.10. Official Signal tag e94e95ec9507b91625ef7ea211331042af35ad6d; Electron 45.4.1 and libsignal 0.108.0. The three old hard-coded display labels are updated before packaging and individually checked against the pinned/adapted file bytes; no other change is allowed in this stamping step. Signal's version remains 8.37.0. These scripts publish nothing.

On an Apple Silicon Mac or x64 Windows runner, use the same inputs as original-shell-836.yml: checkout this commit with Git history and core.autocrlf=false, then checkout 9915aa5b18c20661e57eaa914b3f0bbda5064879 at .upstream-inputs. The source ZIP includes the three exact Git snapshots; restore.py checks out both worktrees offline. Install Git, Python 3.11+ and the workflow's Node 24, Xcode CLI utilities/Swift on macOS or .NET Framework C# compiler, PowerShell and 7-Zip on Windows. The first build needs network access for pinned packaging tools and native/platform dependencies.

Run these commands individually; stop on the first failure:

    python scripts/core836/official_input.py
python scripts/core836/stage.py .build/official-app
    python scripts/core836/port-renderer.py
    python scripts/core836/port-host.py
    python scripts/core836/assemble-smoke.py
    python scripts/core836/package-candidate.py --source

For release qualification, run the branch's full native workflow including on-screen checks and account switching, on both target operating systems. Successful packaging alone is not a runtime/real-account signoff. Only the installer in .build/core836-final corresponding to candidate.json should be uploaded after required gates. The executable for on-screen checks is .build/core836-final/payload/海拓.exe or .build/core836-final/payload/海拓.app. Verification first mounts the final DMG read-only, or extracts the final NSIS application archive without invoking the installer. It queries platform, architecture and Electron version from the extracted executable in Node mode, then checks the SHA256 for adapted bundles, original 1.6.9 modules, libsignal JS bindings (compared to the byte-verified official platform archive), native modules and the pinned upstream files, and rejects donor integration or runtime test-hook entrypoints.

The platform-labelled source ZIP restores tracked, editable shell/port source and the pinned upstream distribution/packaging inputs. It is not an archive of upstream authors' original TypeScript files or of a developer's installed tools. No pre-existing user profile or credentials are needed to restore the trees. Tool downloads, timestamps, signing and DMG/NSIS metadata preclude a promise of byte-for-byte identical future installers. The macOS candidate uses ad-hoc signing; Windows has no Authenticode publisher signature. Check the SHA256 of the actual tested installer, not a previous file with a similar name.

Signal upstream automatic updates are disabled in production. Install a complete Haituo update for both host and core. The independent Signal build-expiry check remains enabled.
