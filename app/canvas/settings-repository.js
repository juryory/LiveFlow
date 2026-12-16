const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');

/** Edit only the shared settings table; never bootstrap or migrate legacy tasks. */
async function createSettingsRepository(file, {SQL: suppliedSQL} = {}) {
  const SQL = suppliedSQL || await require('sql.js')();
  const target = path.resolve(file);
  const open = () => {
    if (!fs.existsSync(target)) return new SQL.Database();
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error('设置数据库不能是符号链接');
    return new SQL.Database(fs.readFileSync(target));
  };
  const repository = {
    file: target,
    getAll() {
      if (!fs.existsSync(target)) return {};
      const database = open();
      try {
        if (!database.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'").length) return {};
        const result = database.exec('SELECT key, value FROM settings');
        return Object.fromEntries(result[0]?.values || []);
      } finally { database.close(); }
    },
    set(key, value) { repository.setMany({[key]: value}); },
    setMany(values, {replace=false}={}) {
      // Re-open the current file on every write so unrelated tables remain intact.
      const database = open();
      const temporary = `${target}.tmp-${randomUUID()}`;
      try {
        database.run('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
        if (replace) database.run('PRAGMA secure_delete=ON');
        database.run('BEGIN TRANSACTION');
        if (replace) database.run('DELETE FROM settings');
        const statement = database.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`);
        try {
          for (const [key, value] of Object.entries(values)) statement.run([key, value == null ? null : String(value)]);
        } finally { statement.free(); }
        database.run('COMMIT');
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(temporary, Buffer.from(database.export()), {flag: 'wx', mode: 0o600});
        fs.renameSync(temporary, target);
        try { fs.chmodSync(target, 0o600); } catch (_) { /* Windows permissions are inherited from the workspace. */ }
      } finally {
        database.close();
        try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
  };
  return repository;
}

module.exports = {createSettingsRepository};
