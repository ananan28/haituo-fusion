'use strict';
/*
The protected settings store: how Haituo keeps translation-settings.json and the translation cache without
ever destroying what is already on disk.

This is a straight port of the code the 1.6.x line carried inside a splice in bundles/main.js (the region
starting at `const HaituoProtectedBlockedFiles`). Nothing here is new behaviour; what changed is the address.
The borrowed identifiers of the splice became constructor parameters — p became deps.electron, m became
deps.fs, s became deps.path, X became deps.log — which is also what makes the regression tests runnable
against a fake filesystem instead of slicing text out of a minified bundle.

The rules that stay, because each one is a real failure that was paid for:
- P0-02 read gate: a file that exists but was never read back successfully this session is never overwritten.
  A pre-ready read is deferred, not retried in a loop — that loop froze app.ready and wiped settings on reboot.
- P0-02 write gate: encryption is trusted only after an encrypt→decrypt round-trip inside the same call, so an
  unverified encrypted write (the 1.4.5 macOS startup hang) can never be the last thing a user sees.
- Single writer: only the main profile owns translation-settings.json. safeStorage derives a different key per
  userData, so a child-profile write made every later save unreadable and silently reset the pools.
- Undecryptable files are renamed and kept, never deleted; backups are restored before defaults win.
- haituoProtectedDescribeError redacts long base64 runs: settings logs must not carry key material.
*/

function create(deps) {
  const { fs: m, path: s, electron: p, log: X = console } = deps;
  const info = (message) => X.info?.(message);
  const warn = (message) => X.warn?.(message);
  const error = (message) => X.error?.(message);

  const blockedFiles = new Set();
  // P0-02: files read back successfully (or genuinely absent) this session. haituoProtectedWrite refuses to
  // touch any other file, so a failed or deferred read can never be "repaired" by overwriting real settings.
  const readOk = new Set();
  // P0-02: encrypted files seen before app ready, when safeStorage is unusable.
  const deferred = new Map();

  function describeError(value) {
    // Logs must never contain key material, plaintext or full configs.
    const message = String(value && value.code || value && value.message || value || ``);
    return message.replace(/[A-Za-z0-9+/=]{24,}/gu, `[redacted]`).slice(0, 120);
  }

  function appReady() {
    try {
      return typeof p.app?.isReady === `function` ? p.app.isReady() : !0;
    } catch {
      return !0;
    }
  }

  function decryptPayload(data) {
    try {
      return { ok: !0, value: p.safeStorage.decryptString(Buffer.from(data, `base64`)) };
    } catch (err) {
      return { ok: !1, error: err };
    }
  }

  async function decryptAfterReady(data, attempts = 6, delayMs = 500) {
    // Keychain prompts can take a moment even after ready. Retry without ever blocking the event loop; a
    // persistent denial stays unreadable and the write gate keeps protecting the file until a later launch.
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const result = decryptPayload(data);
      if (result.ok) return result;
      lastError = result.error;
      attempt === 0 && warn(`haituo: settings decrypt failed after app ready (${describeError(result.error)}); retrying without blocking`);
      if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
    }
    return { ok: !1, error: lastError };
  }

  function listBackups(file) {
    try {
      const dir = s.dirname(file), base = s.basename(file);
      return m.readdirSync(dir).filter(name => name.startsWith(`${base}.unreadable-`)).sort().map(name => s.join(dir, name));
    } catch {
      return [];
    }
  }

  function read(file, fallback) {
    let raw;
    try {
      raw = m.readFileSync(file, `utf8`);
    } catch (err) {
      // First run: no file yet — nothing exists that a write could destroy.
      if (err && err.code === `ENOENT`) {
        readOk.add(file);
        return fallback;
      }
      warn(`haituoProtectedRead: cannot read ${s.basename(file)}: ${describeError(err)}`);
      return fallback;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Unrecoverable garbage. Keep it on disk for salvage; the write gate refuses to replace it with defaults.
      warn(`haituoProtectedRead: ${s.basename(file)} is not valid JSON; keeping the existing file untouched`);
      blockedFiles.add(file);
      return fallback;
    }
    if (parsed && parsed.haituoEncrypted === 1 && typeof parsed.data === `string` && parsed.data) {
      if (!appReady()) {
        // P0-02: safeStorage is unusable before app ready. Defer: return the fallback now, recover the real
        // contents after ready, and let the write gate keep the on-disk file untouched in between.
        deferred.set(file, { fallback });
        info(`haituo: encrypted ${s.basename(file)} read deferred until app ready (real settings stay on disk)`);
        return fallback;
      }
      const result = decryptPayload(parsed.data);
      let decrypted = null;
      if (result.ok) decrypted = result.value;
      else {
        warn(`haituoProtectedRead: decryption failed for ${s.basename(file)}; keeping the existing file so it stays recoverable: ${describeError(result.error)}`);
        deferred.set(file, { fallback });
      }
      if (typeof decrypted !== `string` || !decrypted) {
        if (result.ok) warn(`haituoProtectedRead: decryption produced no data for ${s.basename(file)}; keeping the existing file so it stays recoverable`);
        blockedFiles.add(file);
        return fallback;
      }
      try {
        const value = JSON.parse(decrypted);
        if (value && typeof value === `object`) {
          blockedFiles.delete(file);
          readOk.add(file);
          return value;
        }
        warn(`haituoProtectedRead: decrypted payload of ${s.basename(file)} is not an object; keeping the existing file untouched`);
      } catch (err) {
        warn(`haituoProtectedRead: decrypted payload of ${s.basename(file)} is not valid JSON; keeping the existing file untouched: ${describeError(err)}`);
      }
      blockedFiles.add(file);
      return fallback;
    }
    if (parsed && typeof parsed === `object`) {
      blockedFiles.delete(file);
      readOk.add(file);
      return parsed;
    }
    warn(`haituoProtectedRead: ${s.basename(file)} does not hold an object; keeping the existing file untouched`);
    blockedFiles.add(file);
    return fallback;
  }

  function write(file, value) {
    if (!readOk.has(file)) {
      // P0-02: a file that exists but was never read back successfully this session (deferred pre-ready read,
      // keychain denial, or corruption) holds real user settings a write could destroy — refuse. A file that
      // genuinely does not exist is a first run: the save must land.
      let exists = !0;
      try {
        m.readFileSync(file, `utf8`);
      } catch (err) {
        exists = !(err && err.code === `ENOENT`);
      }
      if (exists) {
        warn(`haituoProtectedWrite: refusing to overwrite ${s.basename(file)} because its current contents were never read back successfully this session`);
        return !1;
      }
    }
    m.mkdirSync(s.dirname(file), { recursive: !0 });
    let payload = ``;
    // Encrypted storage is attempted on every platform, including macOS: the 1.4.5 macOS startup hang came from
    // an *unverified* encrypted write, so an encrypted payload is only trusted after a full encrypt→decrypt
    // round-trip in this very call. Any failure falls back to plaintext 0600 — a save always lands and is
    // always readable again.
    try {
      if (p.safeStorage.isEncryptionAvailable()) {
        const serialized = JSON.stringify(value);
        const blob = p.safeStorage.encryptString(serialized);
        if (blob?.length && p.safeStorage.decryptString(blob) === serialized) payload = JSON.stringify({
          haituoEncrypted: 1,
          data: Buffer.from(blob).toString(`base64`)
        });
        else warn(`haituoProtectedWrite: safeStorage round-trip failed for ${s.basename(file)}; falling back to a plaintext file`);
      }
    } catch (err) {
      warn(`haituoProtectedWrite: safeStorage encryption failed for ${s.basename(file)}; falling back to a plaintext file: ${describeError(err)}`);
    }
    payload || (payload = JSON.stringify(value));
    const temporary = `${file}.${process.pid}.tmp`;
    m.writeFileSync(temporary, payload, { encoding: `utf8`, mode: 384 });
    m.renameSync(temporary, file);
    return !0;
  }

  // Recovery after app.ready: decrypt what the pre-ready read had to defer, and if a file stays unreadable,
  // restore the newest backup that still decrypts instead of silently running on defaults. `owns(file)`
  // carries the single-writer rule — a child profile may recover its own cache but never the shared settings.
  //
  // A caller may classify a file by handing recover() `{ file, kind }` instead of a bare path. The kind is what
  // licenses the last resort, and each kind's rule is a paid-for failure of its own, so the two strings are kept
  // exactly as 1.6.9 logged them (his main.log is read by the same habit across versions):
  // - `settings` quarantines only on Windows. DPAPI keys are stable per user profile, so a settings file written
  //   under a different key — the old cross-profile writes to this shared path — can never decrypt here, and
  //   without a fresh start every save stays refused forever. Off Windows the same file may yet decrypt after a
  //   keychain answer, so it is left alone and the user keeps the on-disk ciphertext.
  // - `cache` quarantines anywhere: cross-platform ciphertext (a macOS keychain blob opened on Windows) is
  //   unrecoverable by definition, and a translation cache is worth a rename, not a dialog.
  // Both rename and keep. Nothing in this module deletes a file, ever.
  const QUARANTINE = {
    settings: {
      winOnly: !0, suffix: `unreadable-`,
      preserved: name => `haituo: settings stayed undecryptable on Windows; preserved the old file as ${name} and started fresh so saves are accepted again`,
      failed: `haituo: could not recover the undecryptable settings file: `,
      dialog: name => ({
        type: `warning`,
        buttons: [ `知道了` ],
        title: `设置文件无法解密`,
        message: `检测到加密设置文件无法解密，海拓已用默认设置继续运行。`,
        detail: `原文件已完整保留为 ${name}（未删除）。请重新填写 API 配置；如需找回旧设置，请保留该备份并携带 main.log 联系支持。`
      }),
    },
    cache: {
      winOnly: !1, suffix: `undecryptable-`,
      preserved: name => `haituo: translation cache undecryptable on this platform; quarantined as ${name} (original preserved) and starting a fresh cache`,
      failed: `haituo: could not quarantine undecryptable translation cache: `,
    },
  };

  async function recover(files, { owns = () => !0, onRecover, onFresh, notify = () => {}, platform = process.platform } = {}) {
    // A dialog is never the reason a file was unreadable, so it must never be the reason recovery is reported as
    // having failed: a caller whose notify throws (no screen, a sync stub, a destroyed app) still gets the rename,
    // the gate opened and the log line.
    const tell = (options) => {
      try {
        Promise.resolve(notify(options)).catch(() => {});
      } catch (err) {
        warn(`haituo: settings dialog could not be shown: ${describeError(err)}`);
      }
    };
    const kinds = new Map();
    const listed = [];
    for (const entry of files) {
      const file = typeof entry === `string` ? entry : entry?.file;
      if (!file) continue;
      listed.push(file);
      const kind = typeof entry === `string` ? null : entry?.kind;
      if (kind) kinds.set(file, kind);
    }
    const candidates = new Set(deferred.keys());
    for (const file of listed) {
      if (readOk.has(file) || candidates.has(file) || !owns(file)) continue;
      try {
        m.statSync(file);
      } catch {
        continue;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(m.readFileSync(file, `utf8`));
      } catch {}
      if (!parsed || parsed.haituoEncrypted !== 1 || typeof parsed.data !== `string` || !parsed.data) continue;
      if (!decryptPayload(parsed.data).ok) candidates.add(file);
    }
    for (const file of candidates) {
      if (!owns(file)) continue;
      try {
        let payload = null;
        try {
          const parsed = JSON.parse(m.readFileSync(file, `utf8`));
          if (parsed && parsed.haituoEncrypted === 1 && typeof parsed.data === `string` && parsed.data) payload = parsed.data;
        } catch (err) {
          if (!err || err.code !== `ENOENT`) warn(`haituoRecoverDeferredProtectedReads: cannot re-read ${s.basename(file)}: ${describeError(err)}`);
        }
        let value = null;
        if (payload !== null) {
          const result = await decryptAfterReady(payload);
          if (result.ok && typeof result.value === `string` && result.value) {
            try {
              const parsedValue = JSON.parse(result.value);
              if (parsedValue && typeof parsedValue === `object` && !Array.isArray(parsedValue)) value = parsedValue;
            } catch {}
          }
          if (!value) warn(`haituo: ${s.basename(file)} undecryptable after app ready; falling back to the newest readable backup`);
        }
        if (value) {
          deferred.delete(file); blockedFiles.delete(file); readOk.add(file);
          onRecover && await onRecover(file, value, { source: `main` });
          continue;
        }
        for (const backup of listBackups(file).reverse()) {
          let backupValue = null;
          try {
            const parsed = JSON.parse(m.readFileSync(backup, `utf8`));
            if (parsed && parsed.haituoEncrypted === 1 && typeof parsed.data === `string` && parsed.data) {
              const result = await decryptAfterReady(parsed.data, 2, 250);
              if (result.ok && typeof result.value === `string`) {
                const parsedValue = JSON.parse(result.value);
                if (parsedValue && typeof parsedValue === `object` && !Array.isArray(parsedValue)) backupValue = parsedValue;
              }
            }
          } catch {}
          if (!backupValue) continue;
          warn(`haituo: ${s.basename(file)} could not be read; restoring settings from backup ${s.basename(backup)}`);
          deferred.delete(file); blockedFiles.delete(file); readOk.add(file);
          onRecover && await onRecover(file, backupValue, { source: `backup`, backup });
          tell({
            type: `info`,
            buttons: [ `知道了` ],
            title: `设置已从备份恢复`,
            message: `上次启动未能读取加密设置，已从自动备份恢复。`,
            detail: `备份文件：${s.basename(backup)}。如设置仍异常，请携带 main.log 联系支持。`
          });
          break;
        }
        if (!readOk.has(file)) {
          error(`haituo: ${s.basename(file)} and its backups are unreadable; the real settings stay preserved on disk and recovery will retry on next launch`);
          const kind = kinds.get(file);
          const policy = kind ? QUARANTINE[kind] : null;
          /* No classification means no licence: a caller that hands recover() a bare path gets the old behaviour
           * (leave the bytes, keep the write gate shut) and cannot be surprised by a renamed settings file.
           */
          if (policy && (!policy.winOnly || platform === `win32`)) try {
            const quarantined = `${file}.${policy.suffix}${Date.now()}`;
            m.renameSync(file, quarantined);
            readOk.add(file);
            deferred.delete(file);
            blockedFiles.delete(file);
            warn(policy.preserved(s.basename(quarantined)));
            // The dialog is shown first and the fresh start runs after it, each with its own failure line: the
            // rename is the fact the user needs (his settings are on disk, not gone), and a caller whose defaults
            // hand-off throws must not take that sentence down with it.
            policy.dialog && tell(policy.dialog(s.basename(quarantined)));
            if (onFresh) try {
              await onFresh(file, { quarantined, kind });
            } catch (err) {
              warn(`haituo: ${s.basename(file)} was quarantined but the fresh start did not apply: ${describeError(err)}`);
            }
          } catch (err) {
            warn(`${policy.failed}${describeError(err)}`);
          }
        }
      } catch (err) {
        warn(`haituoRecoverDeferredProtectedReads: recovery of ${s.basename(file)} failed: ${describeError(err)}`);
      }
    }
  }

  return {
    read,
    write,
    recover,
    describeError,
    appReady,
    decryptPayload,
    decryptAfterReady,
    listBackups,
    state: { blockedFiles, readOk, deferred },
  };
}

module.exports = { create };
