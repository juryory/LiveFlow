/**
 * SQLite数据库初始化 (使用sql.js)
 */

const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');
const config = require('../config');

const DB_PATH = path.join(config.server.dataDir, 'liveflow.db');

// 数据库实例
let db = null;
let SQL = null;

/**
 * 初始化数据库
 */
const initDatabase = async () => {
  if (db) return db;

  SQL = await initSqlJs();

  // 确保数据目录存在
  if (!fs.existsSync(config.server.dataDir)) {
    fs.mkdirSync(config.server.dataDir, { recursive: true });
  }

  // 尝试加载现有数据库
  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  // 创建任务表
  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      video_name TEXT,
      video_path TEXT,
      status TEXT DEFAULT 'pending',
      current_step TEXT,
      progress INTEGER DEFAULT 0,
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // 创建步骤详情表
  db.run(`
    CREATE TABLE IF NOT EXISTS task_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT,
      step_name TEXT,
      step_order INTEGER,
      status TEXT DEFAULT 'pending',
      output_path TEXT,
      error_message TEXT,
      started_at DATETIME,
      completed_at DATETIME,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )
  `);

  // 创建索引
  db.run(`CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_steps_task ON task_steps(task_id)`);

  saveDatabase();

  return db;
};

/**
 * 保存数据库到文件
 */
const saveDatabase = () => {
  if (db) {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_PATH, buffer);
  }
};

/**
 * 获取当前时间字符串
 */
const getCurrentTimestamp = () => {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
};

/**
 * 任务相关操作
 */
const taskOps = {
  create: (id, videoName, videoPath) => {
    const createdAt = getCurrentTimestamp();
    db.run(
      `INSERT INTO tasks (id, video_name, video_path, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      [id, videoName, videoPath, createdAt, createdAt]
    );
    saveDatabase();
    return id;
  },

  get: (id) => {
    const result = db.exec('SELECT * FROM tasks WHERE id = ?', [id]);
    if (result.length === 0 || result[0].values.length === 0) return null;

    const columns = result[0].columns;
    const values = result[0].values[0];
    const task = {};
    columns.forEach((col, i) => task[col] = values[i]);
    return task;
  },

  getAll: (limit = 50, offset = 0) => {
    const result = db.exec(
      `SELECT * FROM tasks ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    if (result.length === 0) return [];

    const columns = result[0].columns;
    return result[0].values.map(values => {
      const task = {};
      columns.forEach((col, i) => task[col] = values[i]);
      return task;
    });
  },

  update: (id, updates) => {
    updates.updated_at = getCurrentTimestamp();
    const fields = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), id];
    db.run(`UPDATE tasks SET ${fields} WHERE id = ?`, values);
    saveDatabase();
  },

  updateProgress: (id, step, progress) => {
    const updatedAt = getCurrentTimestamp();
    db.run(
      `UPDATE tasks SET current_step = ?, progress = ?, updated_at = ? WHERE id = ?`,
      [step, progress, updatedAt, id]
    );
    saveDatabase();
  },

  delete: (id) => {
    // 先删除关联的步骤
    db.run('DELETE FROM task_steps WHERE task_id = ?', [id]);
    db.run('DELETE FROM tasks WHERE id = ?', [id]);
    saveDatabase();
  }
};

/**
 * 步骤相关操作
 */
const stepOps = {
  create: (taskId, stepName, stepOrder) => {
    const result = db.run(
      `INSERT INTO task_steps (task_id, step_name, step_order, status) VALUES (?, ?, ?, 'pending')`,
      [taskId, stepName, stepOrder]
    );
    saveDatabase();
    return result.lastInsertRowid || db.exec('SELECT last_insert_rowid() as id')[0].values[0][0];
  },

  get: (id) => {
    const result = db.exec('SELECT * FROM task_steps WHERE id = ?', [id]);
    if (result.length === 0 || result[0].values.length === 0) return null;

    const columns = result[0].columns;
    const values = result[0].values[0];
    const step = {};
    columns.forEach((col, i) => step[col] = values[i]);
    return step;
  },

  getByTask: (taskId) => {
    const result = db.exec(
      `SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order`,
      [taskId]
    );
    if (result.length === 0) return [];

    const columns = result[0].columns;
    return result[0].values.map(values => {
      const step = {};
      columns.forEach((col, i) => step[col] = values[i]);
      return step;
    });
  },

  update: (id, updates) => {
    const fields = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    const values = [...Object.values(updates), id];
    db.run(`UPDATE task_steps SET ${fields} WHERE id = ?`, values);
    saveDatabase();
  },

  start: (id) => {
    const startedAt = getCurrentTimestamp();
    db.run(
      `UPDATE task_steps SET status = 'running', started_at = ? WHERE id = ?`,
      [startedAt, id]
    );
    saveDatabase();
  },

  complete: (id, outputPath = null) => {
    const completedAt = getCurrentTimestamp();
    db.run(
      `UPDATE task_steps SET status = 'completed', output_path = ?, completed_at = ? WHERE id = ?`,
      [outputPath, completedAt, id]
    );
    saveDatabase();
  },

  fail: (id, errorMessage) => {
    const completedAt = getCurrentTimestamp();
    db.run(
      `UPDATE task_steps SET status = 'failed', error_message = ?, completed_at = ? WHERE id = ?`,
      [errorMessage, completedAt, id]
    );
    saveDatabase();
  }
};

/**
 * 关闭数据库
 */
const closeDatabase = () => {
  if (db) {
    saveDatabase();
    db.close();
    db = null;
  }
};

module.exports = {
  initDatabase,
  saveDatabase,
  closeDatabase,
  taskOps,
  stepOps,
  getDb: () => db
};