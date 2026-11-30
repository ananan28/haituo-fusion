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
  async function recover(files, { owns = () => !0, onRecover, notify = () => {} } = {}) {
    const candidates = new Set(deferred.keys());
    for (const file of files.filter(Boolean)) {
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
          notify({
            type: `info`,
            buttons: [ `知道了` ],
            title: `设置已从备份恢复`,
            message: `上次启动未能读取加密设置，已从自动备份恢复。`,
            detail: `备份文件：${s.basename(backup)}。如设置仍异常，请携带 main.log 联系支持。`
          }).catch?.(() => {});
          break;
        }
        if (!readOk.has(file)) error(`haituo: ${s.basename(file)} and its backups are unreadable; the real settings stay preserved on disk and recovery will retry on next launch`);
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
