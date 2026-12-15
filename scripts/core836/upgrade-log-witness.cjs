'use strict';
// Disposable upgrade fixture only. Never return paths, raw log text, keys or identifiers.
const fs = require('node:fs');
const MAX = 256 * 1024;
const rules = {
  decryptStarted: /getSQLKey: decrypting key/i,
  decryptUnavailable: /can't decrypt database key|safeStorage.{0,60}decryption (?:is not available|failed)|Error while decrypting the ciphertext/i,
  keyMismatch: /getSQLKey: decrypted modern key mismatch with legacy key/i,
  dbInitFailed: /onDatabaseInitializationError|Failed to initialize SQL/i,
  dbFormatError: /SQLITE_NOTADB|file is not a database/i,
  dbVersionFromFuture: /DBVersionFromFutureError/,
  mainFatal: /Unhandled Error|Unhandled Promise Rejection|Render process is gone/i,
};
function withFile(file, fn) {
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); const st = fs.fstatSync(fd); if (st.isFile()) return fn(fd, st); }
  catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
}
function baseline(paths) {
  return paths.map(file => ({ file, old: withFile(file, (_, s) => ({ dev: s.dev, ino: s.ino, size: s.size })) }));
}
function snapshot(files) {
  const flags = new Set(); let changedLogs = 0;
  for (const { file, old } of files) withFile(file, (fd, s) => {
    const pos = Math.max(old && old.dev === s.dev && old.ino === s.ino && old.size <= s.size ? old.size : 0, s.size - MAX);
    if (pos === s.size) return;
    const buf = Buffer.alloc(s.size-pos);
    const len = fs.readSync(fd,buf,0,buf.length,pos);
    if (!len) return;
    changedLogs++;
    const tail = buf.toString('utf8',0,len);
    for (const [flag, re] of Object.entries(rules)) if (re.test(tail)) flags.add(flag);
  });
  return {changedLogs, markers:[...flags].sort()};
}
module.exports={baseline,snapshot};
