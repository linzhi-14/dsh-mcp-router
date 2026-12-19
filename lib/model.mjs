import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
export const PROFILE_DIR = process.env.DSH_PROFILE_DIR || path.join(DSH_HOME, 'profiles', 'desktop');
export const OFFICIAL = { provider: 'deepseek-account', model: 'deepseek-flash' };

/** 侧车配置文件路径：~/.dsh/<pluginId>.json */
export function selectionPath(pluginId) {
  return path.join(DSH_HOME, pluginId + '.json');
}

/** 读取用户选择的模型 {provider,model}；没有则返回 null。 */
export function readSelection(pluginId) {
  try {
    const j = JSON.parse(fs.readFileSync(selectionPath(pluginId), 'utf8'));
    if (j && typeof j.provider === 'string' && j.provider && typeof j.model === 'string' && j.model) {
      return { provider: j.provider, model: j.model };
    }
  } catch {}
  return null;
}

/**
 * 读取 DSH 本地模型列表：官方默认 + 扫描 profile cordis.patch.yml 里 llm-pi-ai
 * providers 下声明的模型。不维护单独的模型列表文件。
 */
export function readLocalModels() {
  const out = [];
  const seen = new Set();
  const add = (provider, model, label) => {
    if (!provider || !model) return;
    const id = provider + '/' + model;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ provider, model, label: label || model, id });
  };
  add(OFFICIAL.provider, OFFICIAL.model, 'DeepSeek Flash（官方默认）');
  let text = '';
  try { text = fs.readFileSync(path.join(PROFILE_DIR, 'cordis.patch.yml'), 'utf8'); } catch { return out; }
  const lines = text.split(/\r?\n/);
  let provIndent = -1;
  let provider = null;
  let modelsIndent = -1;
  let inModels = false;
  for (const raw of lines) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const indent = raw.match(/^\s*/)[0].length;
    if (/^\s*providers:\s*$/.test(raw)) { provIndent = indent; provider = null; modelsIndent = -1; inModels = false; continue; }
    if (provIndent < 0) continue;
    if (indent <= provIndent) { provIndent = -1; provider = null; inModels = false; continue; }
    if (inModels && indent <= modelsIndent) inModels = false;
    if (!inModels && indent === provIndent + 2 && /^[^:\s][^:]*:\s*$/.test(raw.trim())) {
      provider = raw.trim().slice(0, -1);
      modelsIndent = -1;
      continue;
    }
    if (provider && /^\s*models:\s*$/.test(raw)) { inModels = true; modelsIndent = indent; continue; }
    if (provider && inModels) {
      const m = raw.match(/^\s*- id:\s*(.+?)\s*$/);
      if (m) add(provider, m[1].replace(/^['"]|['"]$/g, ''), m[1].replace(/^['"]|['"]$/g, ''));
    }
  }
  return out;
}

/** 解析候选模型链：所选 → 官方默认 → 配置默认 → 其它本地模型（去重）。 */
export function resolveModelChain(cfg, pluginId) {
  const chain = [];
  const add = (provider, model) => {
    if (!provider || !model) return;
    if (chain.some(c => c.provider === provider && c.model === model)) return;
    chain.push({ provider, model });
  };
  const sel = readSelection(pluginId) || (cfg && cfg.provider && cfg.model ? { provider: cfg.provider, model: cfg.model } : null);
  if (sel) add(sel.provider, sel.model);
  add(OFFICIAL.provider, OFFICIAL.model);
  if (cfg && cfg.provider && cfg.model) add(cfg.provider, cfg.model);
  for (const m of readLocalModels()) add(m.provider, m.model);
  return chain;
}

/**
 * 按候选链依次调用：某个模型抛错就换下一个，全部失败抛出最后一个错误。
 * callStream(llm, opts, timeoutMs) 由调用方提供（各自插件里的 streamText）。
 */
const lastStatus = new Map();
const pendingNotice = new Map();

/** 读取某插件最近一次模型调用的状态（供路由接口展示）。 */
export function readModelStatus(pluginId) {
  return lastStatus.get(pluginId) || null;
}

/** 取走一次待注入对话的模型回退提示（取后清空）。 */
export function takeFallbackNotice(pluginId) {
  const n = pendingNotice.get(pluginId);
  if (n) pendingNotice.delete(pluginId);
  return n || null;
}

/** 写入用户选择的模型到侧车配置文件（原子写）。 */
export function writeSelection(pluginId, provider, model) {
  const file = selectionPath(pluginId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify({ provider, model }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  return { provider, model };
}

export async function streamWithFallback(llm, cfg, pluginId, opts, timeoutMs, callStream) {
  const chain = resolveModelChain(cfg, pluginId);
  const requested = chain[0];
  const tried = [];
  let lastErr = null;
  for (const cand of chain) {
    tried.push(cand.provider + '/' + cand.model);
    try {
      const out = await callStream(llm, { ...opts, provider: cand.provider, model: cand.model }, timeoutMs);
      const used = { provider: cand.provider, model: cand.model };
      const fallback = cand.provider !== requested.provider || cand.model !== requested.model;
      lastStatus.set(pluginId, { at: Date.now(), requested, used, fallback, tried });
      if (fallback) {
        pendingNotice.set(pluginId, '路由器所选模型 ' + requested.provider + '/' + requested.model + ' 调用失败，已临时回退到 ' + used.provider + '/' + used.model + '；请提醒用户到插件配置页更换模型。');
      }
      return out;
    } catch (err) {
      lastErr = err;
    }
  }
  lastStatus.set(pluginId, { at: Date.now(), requested, used: null, fallback: true, tried, error: lastErr && lastErr.message || String(lastErr) });
  pendingNotice.set(pluginId, '路由器所有本地模型都调用失败（最后错误：' + (lastErr && lastErr.message || lastErr) + '），已回退到关键词兜底；请提醒用户到插件配置页更换模型或检查提供方。');
  throw lastErr || new Error('no model available');
}
