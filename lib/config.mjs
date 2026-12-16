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
  routerTimeoutMs: 15000,
  autoGenerateKeywords: true,
  keywordTimeoutMs: 15000,
  mcpConfigPath: path.join(DSH_HOME, 'mcp-servers.json'),
  statePath: path.join(DSH_HOME, 'mcp-router-state.json'),
  routesPath: path.join(DSH_HOME, 'mcp-routes.json'),
};

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function fileMtimeMs(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

export function isConfigExternallyChanged(cfg, state) {
  const mtime = fileMtimeMs(cfg.mcpConfigPath);
  if (!mtime) return false;
  const last = Number(state.lastConfigWriteMs);
  if (Number.isFinite(last) && last > 0) return mtime > last + 1;
  const stateMtime = fileMtimeMs(cfg.statePath);
  return stateMtime > 0 && mtime > stateMtime + 1;
}
