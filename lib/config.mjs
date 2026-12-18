import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

export const DEFAULT_CONFIG = {
  enabled: true,
  provider: 'deepseek-account',
  model: 'deepseek-flash',
  maxServers: 3,
  idleRounds: 5,
  inactivityMs: 120000,
  confirmEnableServers: ['rea', 'frida'],
  routerTimeoutMs: 15000,
  autoGenerateKeywords: true,
  keywordTimeoutMs: 15000,
  mcpConfigPath: path.join(DSH_HOME, 'mcp-servers.json'),
  statePath: path.join(DSH_HOME, 'mcp-router-state.json'),
  routesPath: path.join(DSH_HOME, 'mcp-routes.json'),
};

/** 读取 JSON 文件；不存在、无权限或解析失败时返回 fallback。 */
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** 以格式化 JSON 覆盖写入文件，必要时自动创建父目录。 */
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/** 先写临时文件再重命名覆盖，尽量降低并发读写导致 JSON 损坏的风险。 */
export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

/** 返回文件修改时间（毫秒）；文件不存在或 stat 失败时返回 0。 */
export function fileMtimeMs(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

/**
 * 判断 mcp-servers.json 是否在插件上次写入之后被外部改动过（例如用户在 UI 手动开关）。
 * 新 state 没有 lastConfigWriteMs 时，用 state 文件时间作为兼容基线。
 */
export function isConfigExternallyChanged(cfg, state) {
  const mtime = fileMtimeMs(cfg.mcpConfigPath);
  if (!mtime) return false;
  const last = Number(state.lastConfigWriteMs);
  if (Number.isFinite(last) && last > 0) return mtime > last + 1;
  const stateMtime = fileMtimeMs(cfg.statePath);
  return stateMtime > 0 && mtime > stateMtime + 1;
}
