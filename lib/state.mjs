import { readJson, writeJson, fileMtimeMs } from './config.mjs';

/**
 * 校正持久化状态：补齐 auto/manualWarned 字段；清理已删除的 server，
 * 以及 enabled 与 lastKnown 不一致（说明被外部开关过）的 auto 记录。
 */
export function reconcileState(state, servers) {
  if (!state.auto || typeof state.auto !== 'object') state.auto = {};
  if (!state.manualWarned || typeof state.manualWarned !== 'object') state.manualWarned = {};
  const byName = new Map(servers.map(s => [s.serverName, s]));
  for (const [name, info] of Object.entries(state.auto)) {
    const server = byName.get(name);
    if (!server) { delete state.auto[name]; continue; }
    if (Boolean(server.enabled) !== Boolean(info.lastKnown)) delete state.auto[name];
  }
  return state;
}

/**
 * 根据本轮选中的 server 更新自动开启/闲置关闭状态，必要时写回 mcp-servers.json；
 * 同时维护 manualWarned，最后持久化 state。
 */
export function applyRouting(cfg, state, servers, chosen, matchedNames) {
  const names = new Set(servers.map(s => s.serverName));
  const valid = chosen.filter(n => names.has(n));
  state.turns = (Number(state.turns) || 0) + 1;
  const turn = state.turns;
  let changed = false;

  for (const s of servers) {
    const picked = valid.includes(s.serverName);
    const auto = state.auto[s.serverName];
    if (picked) {
      if (auto) {
        state.auto[s.serverName] = { lastHitTurn: turn, lastKnown: true };
        if (!s.enabled) { s.enabled = true; changed = true; }
      } else if (!s.enabled) {
        s.enabled = true; changed = true;
        state.auto[s.serverName] = { lastHitTurn: turn, lastKnown: true };
      }
    } else if (auto) {
      const idle = turn - (Number(auto.lastHitTurn) || 0);
      if (idle >= cfg.idleRounds && s.enabled) {
        s.enabled = false; changed = true;
        state.auto[s.serverName] = { ...auto, lastKnown: false };
      }
    }
  }

  for (const s of servers) {
    if (!s.enabled) { delete state.manualWarned[s.serverName]; continue; }
    if (state.auto[s.serverName]) { delete state.manualWarned[s.serverName]; continue; }
    if (matchedNames.has(s.serverName)) delete state.manualWarned[s.serverName];
  }

  if (changed) {
    const latest = readJson(cfg.mcpConfigPath, { version: 1, servers: [] });
    writeJson(cfg.mcpConfigPath, { version: 1, ...latest, servers });
  }
  state.lastConfigWriteMs = fileMtimeMs(cfg.mcpConfigPath);
  writeJson(cfg.statePath, { version: 1, turns: state.turns, auto: state.auto, manualWarned: state.manualWarned, lastConfigWriteMs: state.lastConfigWriteMs });
  return { changed, enabled: servers.filter(s => s.enabled).map(s => s.serverName) };
}

/** 工具实现：修改单个 server 的 enabled 写入配置，并清除它的 auto 归属与更新时间基线。 */
export function setServerEnabled(cfg, serverName, enabled) {
  const mcpConfig = readJson(cfg.mcpConfigPath, { version: 1, servers: [] });
  const servers = Array.isArray(mcpConfig.servers) ? mcpConfig.servers : [];
  const target = servers.find(s => s.serverName === serverName);
  if (!target) throw new Error('unknown MCP server "' + serverName + '"');
  target.enabled = Boolean(enabled);
  writeJson(cfg.mcpConfigPath, { version: 1, ...mcpConfig, servers });
  const state = readJson(cfg.statePath, { version: 1, turns: 0, auto: {} });
  if (state.auto && state.auto[serverName]) delete state.auto[serverName];
  writeJson(cfg.statePath, { version: 1, turns: Number(state.turns) || 0, auto: state.auto || {}, manualWarned: state.manualWarned || {}, lastConfigWriteMs: fileMtimeMs(cfg.mcpConfigPath) });
  return serverName + ' enabled=' + target.enabled;
}
