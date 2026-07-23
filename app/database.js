/**
 * SQLite database bootstrap and operations (sql.js).
 */

const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const config = require('../config');

const DB_PATH = path.join(config.server.dataDir, 'liveflow.db');

const WORKFLOW_STEP_KEYS = [
  'transcode',
  'upload',
  'asr',
  'split_srt',
  'short_subtitle',
  'merge_srt',
  'summary_parts',
  'full_transcript',
  'summary_merge',
  'clips_parts',
  'timeline_parts',
  'clips_merge',
  'timeline_merge',
  'article',
  'article2',
  'image_article',
  'denoise_audio',
  'cover',
  'image_cover',
  'html_article'
];

const LEGACY_STEP_KEYS_TO_DROP = ['clips', 'timeline'];

const ALLOWED_TABLES = new Set(['tasks', 'task_steps', 'settings']);
const VALID_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const TASK_UPDATABLE_COLUMNS = new Set([
  'video_name', 'video_path', 'work_dir', 'state_path',
  'status', 'current_step', 'progress', 'error_message',
  'run_mode', 'updated_at'
]);

const STEP_UPDATABLE_COLUMNS = new Set([
  'step_key', 'step_name', 'step_order', 'status',
  'output_path', 'error_message', 'attempt_count',
  'started_at', 'completed_at'
]);

function pickAllowedFields(payload, allowed) {
  const result = {};
  for (const [key, value] of Object.entries(payload || {})) {
    if (allowed.has(key)) {
      result[key] = value;
    }
  }
  return result;
}

function assertSafeTableName(tableName) {
  if (!ALLOWED_TABLES.has(tableName)) {
    throw new Error(`不允许的表名: ${tableName}`);
  }
}

function assertSafeIdentifier(name) {
  if (typeof name !== 'string' || !VALID_IDENTIFIER_RE.test(name)) {
    throw new Error(`不安全的标识符: ${name}`);
  }
}

let db = null;
let SQL = null;

function rowsFromExec(result) {
  if (!result || result.length === 0) {
    return [];
  }

  const [{ columns, values }] = result;
  return values.map((valueRow) => {
    const row = {};
    columns.forEach((column, index) => {
      row[column] = valueRow[index];
    });
    return row;
  });
}

function queryRows(sql, params = []) {
  return rowsFromExec(db.exec(sql, params));
}

function queryFirst(sql, params = []) {
  return queryRows(sql, params)[0] || null;
}

function saveDatabase() {
  if (!db) return;
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function getCurrentTimestamp() {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

function ensureDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function hasColumn(tableName, columnName) {
  assertSafeTableName(tableName);
  return queryRows(`PRAGMA table_info(${tableName})`).some((column) => column.name === columnName);
}

function ensureColumn(tableName, definition) {
  assertSafeTableName(tableName);
  const [columnName, ...rest] = definition.split(/\s+/);
  assertSafeIdentifier(columnName);
  // Disallow embedded statements in the column type definition
  if (/[;]/.test(rest.join(' '))) {
    throw new Error(`不安全的列定义: ${definition}`);
  }
  if (!hasColumn(tableName, columnName)) {
    db.run(`ALTER TABLE ${tableName} ADD COLUMN ${definition}`);
  }
}

function stepKeyFromOrder(stepOrder) {
  if (typeof stepOrder !== 'number') return null;
  return WORKFLOW_STEP_KEYS[stepOrder] || null;
}

function stepKeyFromRecord(step) {
  if (step.step_key) {
    return String(step.step_key);
  }

  const byOrder = stepKeyFromOrder(Number(step.step_order));
  if (byOrder) {
    return byOrder;
  }

  const name = String(step.step_name || '').toLowerCase();
  const heuristics = [
    ['transcode', ['transcode']],
    ['upload', ['upload', 'cos']],
    ['asr', ['asr']],
    ['short_subtitle', ['short_subtitle', '短视频逐字稿', '短视频字幕']],
    ['split_srt', ['split']],
    ['merge_srt', ['merge']],
    ['summary_parts', ['summary_parts', 'gensummary']],
    ['full_transcript', ['full_transcript', 'mergeall']],
    ['summary_merge', ['summary_merge', 'mergesummary']],
    ['article', ['article']],
    ['article2', ['article2']],
    ['image_article', ['imagearticle']],
    ['denoise_audio', ['denoise_audio', 'denoise', '音频降噪', '降噪']],
    ['image_cover', ['image_cover', 'imagecover', '生图文章配图']],
    ['html_article', ['html_article', 'htmlarticle', 'html长图']],
    ['cover', ['cover']],
    ['clips_parts', ['clips_parts']],
    ['clips_merge', ['clips_merge', 'mergeclips']],
    ['timeline_parts', ['timeline_parts']],
    ['timeline_merge', ['timeline_merge', 'mergetimeline']]
  ];

  for (const [stepKey, patterns] of heuristics) {
    if (patterns.some((pattern) => name.includes(pattern))) {
      return stepKey;
    }
  }

  return null;
}

function migrateTaskColumns() {
  ensureColumn('tasks', 'work_dir TEXT');
  ensureColumn('tasks', 'state_path TEXT');
  ensureColumn('tasks', 'run_mode TEXT DEFAULT \'full\'');

  const tasks = queryRows('SELECT id, video_path, work_dir, state_path, run_mode FROM tasks');
  for (const task of tasks) {
    const workDir = task.work_dir || path.dirname(String(task.video_path || ''));
    const statePath = task.state_path || path.join(workDir, 'workflow-state.json');
    const runMode = task.run_mode || 'full';

    db.run(
      `UPDATE tasks
         SET work_dir = ?, state_path = ?, run_mode = ?
       WHERE id = ?`,
      [workDir, statePath, runMode, task.id]
    );
  }
}

function migrateStepColumns() {
  ensureColumn('task_steps', 'step_key TEXT');
  ensureColumn('task_steps', 'attempt_count INTEGER DEFAULT 0');

  const steps = queryRows('SELECT * FROM task_steps ORDER BY task_id ASC, id DESC');
  const grouped = new Map();

  for (const step of steps) {
    const stepKey = stepKeyFromRecord(step) || `legacy_${step.id}`;
    const groupKey = `${step.task_id}:${stepKey}`;
    if (!grouped.has(groupKey)) {
      grouped.set(groupKey, []);
    }
    grouped.get(groupKey).push({ ...step, step_key: stepKey });
  }

  const keepIds = new Set();

  for (const rows of grouped.values()) {
    const keep = rows[0];
    keepIds.add(Number(keep.id));

    const attemptCount = Math.max(
      ...rows.map((row) => Number(row.attempt_count) || 0),
      rows.filter((row) => row.status !== 'pending' || row.started_at || row.completed_at).length
    );

    db.run(
      `UPDATE task_steps
         SET step_key = ?, attempt_count = ?
       WHERE id = ?`,
      [keep.step_key, attemptCount, keep.id]
    );
  }

  for (const step of steps) {
    if (!keepIds.has(Number(step.id))) {
      db.run('DELETE FROM task_steps WHERE id = ?', [step.id]);
      continue;
    }

    const stepKey = stepKeyFromRecord(step) || `legacy_${step.id}`;
    db.run(
      `UPDATE task_steps
         SET step_key = COALESCE(step_key, ?),
             attempt_count = COALESCE(attempt_count, 0)
       WHERE id = ?`,
      [stepKey, step.id]
    );
  }

  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_steps_task_key_unique ON task_steps(task_id, step_key)');
}

function dropLegacyStepKeys() {
  if (!Array.isArray(LEGACY_STEP_KEYS_TO_DROP) || LEGACY_STEP_KEYS_TO_DROP.length === 0) return;
  const placeholders = LEGACY_STEP_KEYS_TO_DROP.map(() => '?').join(', ');
  db.run(
    `DELETE FROM task_steps WHERE step_key IN (${placeholders})`,
    LEGACY_STEP_KEYS_TO_DROP
  );
}

function reconcileInterruptedRuns() {
  const updatedAt = getCurrentTimestamp();

  db.run(
    `UPDATE tasks
        SET status = 'partial',
            run_mode = COALESCE(run_mode, 'resume'),
            error_message = CASE
              WHEN error_message IS NULL OR error_message = '' THEN '服务重启后中断，可从当前步骤继续'
              ELSE error_message
            END,
            updated_at = ?
      WHERE status = 'processing'`,
    [updatedAt]
  );

  db.run(
    `UPDATE task_steps
        SET status = 'pending',
            output_path = NULL,
            error_message = CASE
              WHEN error_message IS NULL OR error_message = '' THEN '服务重启后中断，等待续跑'
              ELSE error_message
            END,
            started_at = NULL,
            completed_at = NULL
      WHERE status = 'running'`
  );
}

async function initDatabase() {
  if (db) return db;

  SQL = await initSqlJs();
  ensureDirectory(config.server.dataDir);

  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      video_name TEXT,
      video_path TEXT,
      work_dir TEXT,
      state_path TEXT,
      status TEXT DEFAULT 'pending',
      current_step TEXT,
      progress INTEGER DEFAULT 0,
      error_message TEXT,
      run_mode TEXT DEFAULT 'full',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS task_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT,
      step_key TEXT,
      step_name TEXT,
      step_order INTEGER,
      status TEXT DEFAULT 'pending',
      output_path TEXT,
      error_message TEXT,
      attempt_count INTEGER DEFAULT 0,
      started_at DATETIME,
      completed_at DATETIME,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run('CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_steps_task ON task_steps(task_id)');

  migrateTaskColumns();
  migrateStepColumns();
  dropLegacyStepKeys();
  reconcileInterruptedRuns();
  saveDatabase();

  return db;
}

const taskOps = {
  create(id, videoName, videoPath, extra = {}) {
    const createdAt = getCurrentTimestamp();
    const workDir = extra.workDir || path.dirname(videoPath);
    const statePath = extra.statePath || path.join(workDir, 'workflow-state.json');
    const runMode = extra.runMode || 'full';

    db.run(
      `INSERT INTO tasks (
        id,
        video_name,
        video_path,
        work_dir,
        state_path,
        status,
        run_mode,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      [id, videoName, videoPath, workDir, statePath, runMode, createdAt, createdAt]
    );
    saveDatabase();
    return id;
  },

  get(id) {
    return queryFirst('SELECT * FROM tasks WHERE id = ?', [id]);
  },

  getAll(limit = 50, offset = 0) {
    return queryRows(
      'SELECT * FROM tasks ORDER BY created_at DESC LIMIT ? OFFSET ?',
      [limit, offset]
    );
  },

  update(id, updates) {
    const filtered = pickAllowedFields(updates, TASK_UPDATABLE_COLUMNS);
    filtered.updated_at = getCurrentTimestamp();
    const keys = Object.keys(filtered);
    if (keys.length === 0) return;

    const fields = keys.map((key) => `${key} = ?`).join(', ');
    const values = [...keys.map((key) => filtered[key]), id];
    db.run(`UPDATE tasks SET ${fields} WHERE id = ?`, values);
    saveDatabase();
  },

  updateProgress(id, step, progress) {
    db.run(
      `UPDATE tasks
          SET current_step = ?, progress = ?, updated_at = ?
        WHERE id = ?`,
      [step, progress, getCurrentTimestamp(), id]
    );
    saveDatabase();
  },

  delete(id) {
    db.run('DELETE FROM task_steps WHERE task_id = ?', [id]);
    db.run('DELETE FROM tasks WHERE id = ?', [id]);
    saveDatabase();
  }
};

const stepOps = {
  create(taskId, stepName, stepOrder, stepKey = null) {
    const resolvedKey = stepKey || stepKeyFromOrder(stepOrder) || `legacy_${taskId}_${stepOrder}`;
    db.run(
      `INSERT INTO task_steps (
        task_id,
        step_key,
        step_name,
        step_order,
        status,
        attempt_count
      ) VALUES (?, ?, ?, ?, 'pending', 0)
      ON CONFLICT(task_id, step_key)
      DO UPDATE SET
        step_name = excluded.step_name,
        step_order = excluded.step_order`,
      [taskId, resolvedKey, stepName, stepOrder]
    );
    saveDatabase();
    return this.getByTaskKey(taskId, resolvedKey);
  },

  ensureForTask(taskId, stepDefinitions) {
    for (const step of stepDefinitions) {
      this.create(taskId, step.name, step.order, step.key);
    }
    return this.getByTask(taskId);
  },

  get(id) {
    return queryFirst('SELECT * FROM task_steps WHERE id = ?', [id]);
  },

  getByTask(taskId) {
    return queryRows(
      'SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order ASC, id ASC',
      [taskId]
    );
  },

  getByTaskKey(taskId, stepKey) {
    return queryFirst(
      'SELECT * FROM task_steps WHERE task_id = ? AND step_key = ?',
      [taskId, stepKey]
    );
  },

  update(id, updates) {
    const filtered = pickAllowedFields(updates, STEP_UPDATABLE_COLUMNS);
    const keys = Object.keys(filtered);
    if (keys.length === 0) return;

    const fields = keys.map((key) => `${key} = ?`).join(', ');
    const values = [...keys.map((key) => filtered[key]), id];
    db.run(`UPDATE task_steps SET ${fields} WHERE id = ?`, values);
    saveDatabase();
  },

  resetByTaskKeys(taskId, stepKeys) {
    const keys = Array.from(new Set((stepKeys || []).filter(Boolean)));
    if (keys.length === 0) return;

    const placeholders = keys.map(() => '?').join(', ');
    db.run(
      `UPDATE task_steps
          SET status = 'pending',
              output_path = NULL,
              error_message = NULL,
              started_at = NULL,
              completed_at = NULL
        WHERE task_id = ?
          AND step_key IN (${placeholders})`,
      [taskId, ...keys]
    );
    saveDatabase();
  },

  start(id) {
    db.run(
      `UPDATE task_steps
          SET status = 'running',
              error_message = NULL,
              started_at = ?,
              completed_at = NULL,
              attempt_count = COALESCE(attempt_count, 0) + 1
        WHERE id = ?`,
      [getCurrentTimestamp(), id]
    );
    saveDatabase();
  },

  complete(id, outputPath = null) {
    db.run(
      `UPDATE task_steps
          SET status = 'completed',
              output_path = ?,
              error_message = NULL,
              completed_at = ?
        WHERE id = ?`,
      [outputPath, getCurrentTimestamp(), id]
    );
    saveDatabase();
  },

  fail(id, errorMessage) {
    db.run(
      `UPDATE task_steps
          SET status = 'failed',
              error_message = ?,
              completed_at = ?
        WHERE id = ?`,
      [errorMessage, getCurrentTimestamp(), id]
    );
    saveDatabase();
  }
};

const settingsOps = {
  getAll() {
    const rows = queryRows('SELECT key, value FROM settings');
    return rows.reduce((acc, row) => {
      acc[row.key] = row.value;
      return acc;
    }, {});
  },

  set(key, value) {
    const updatedAt = getCurrentTimestamp();
    db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE
         SET value = excluded.value,
             updated_at = excluded.updated_at`,
      [key, value === null || value === undefined ? null : String(value), updatedAt]
    );
    saveDatabase();
  },

  setMany(obj) {
    const updatedAt = getCurrentTimestamp();
    for (const [key, value] of Object.entries(obj)) {
      db.run(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE
           SET value = excluded.value,
               updated_at = excluded.updated_at`,
        [key, value === null || value === undefined ? null : String(value), updatedAt]
      );
    }
    saveDatabase();
  }
};

function closeDatabase() {
  if (!db) return;
  saveDatabase();
  db.close();
  db = null;
}

module.exports = {
  WORKFLOW_STEP_KEYS,
  initDatabase,
  saveDatabase,
  closeDatabase,
  taskOps,
  stepOps,
  settingsOps,
  getCurrentTimestamp,
  getDb: () => db
};
