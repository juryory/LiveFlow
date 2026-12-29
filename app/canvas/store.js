const managed = require('./managed');
const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const {validId, fail} = require('./graph');

class CanvasStore {
  constructor(root, onSave) { this.onSave = onSave; this.root = path.resolve(root); fs.mkdirSync(this.root, {recursive: true}); }
  file(id) {
    if (!validId(id)) fail('项目标识无效');
    return path.join(this.root, `${id}.json`);
  }
  get(id) {
    const file = this.file(id);
    if (!fs.existsSync(file)) fail('项目不存在', 404);
    return JSON.parse(fs.readFileSync(file, 'utf8'),managed.loadField);
  }
  list() {
    return fs.readdirSync(this.root).filter(name => /^[A-Za-z0-9_-]+\.json$/.test(name))
      .map(name => this.get(name.slice(0, -5)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  save(project) {
    project.revision += 1;
    project.updatedAt = new Date().toISOString();
    const target = this.file(project.id), temporary = `${target}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(project, managed.policy()?managed.saveField:null, 2));
    fs.renameSync(temporary, target);
    this.onSave?.(project);
    return project;
  }
  create(name) {
    return this.save({id: randomUUID(), name: String(name || '未命名工作流').slice(0, 150), revision: 0,
      createdAt: new Date().toISOString(), graph: {nodes: [], edges: []}, assets: [], runtime: {}, run: null});
  }
}
module.exports = {CanvasStore};
