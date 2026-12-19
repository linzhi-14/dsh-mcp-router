/**
 * dsh-mcp-router — 场景化 MCP server 自动开关插件
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_CONFIG, readJson, writeJson, fileMtimeMs, isConfigExternallyChanged } from './lib/config.mjs';
import { isGreeting, extractTextFromUserMessages, lastUserMessageId } from './lib/text.mjs';
import { streamText, parseServerNames } from './lib/llm.mjs';
import { ensureRoutesFile, readRoutes, keywordGate, serverHint } from './lib/catalog.mjs';
import { createMcpKeywordSyncer } from './lib/auto-routes.mjs';
import { reconcileState, applyRouting, setServerEnabled } from './lib/state.mjs';
import { streamWithFallback, takeFallbackNotice } from './lib/model.mjs';
import { registerModelRoutes } from './lib/model-http.mjs';

export const name = 'dsh-mcp-router';
export const inject = ['llm', 'tools', 'webServer'];

/**
 * 插件入口：初始化关键词同步器、闲置计时器与 mcp_router_set_enabled 工具，
 * 并挂载 agent/pre-step 路由处理逻辑。
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  if (!cfg.enabled) return;
  try { registerModelRoutes(ctx, 'dsh-mcp-router', cfg); } catch (err) { ctx.logger?.warn?.('dsh-mcp-router: model route failed: ' + (err && err.message || err)); }
  ctx.logger?.info?.('dsh-mcp-router: loaded (provider=' + cfg.provider + ', model=' + cfg.model + ', idleRounds=' + cfg.idleRounds + ', inactivityMs=' + cfg.inactivityMs + ')');
  try { ensureRoutesFile(cfg.routesPath); } catch (err) { ctx.logger?.warn?.('dsh-mcp-router: ensure routes failed: ' + (err && err.message || err)); }
  const keywordSyncer = createMcpKeywordSyncer(ctx, cfg, cfg.routesPath);

  const seenMsg = new Map();
  const trackedAgents = new Map();
  const heavySuggested = new Map(); // agentId -> Set(serverName)：大工具集 MCP 已提示过的服务器
  let idleTimer = null;

  /** 判断是否为 dsh-auto-memory 后台工作台或后台子代理的提示，避免日志内容误触发全局 MCP 路由。 */
  function isBackgroundMemoryText(text) {
    return /^\s*【(?:后台子代理行为约束|记忆中枢)/.test(String(text || ''));
  }

  /** 清除当前正在等待的闲置关闭定时器。 */
  function clearIdleTimer() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  }

  /**
   * 关闭所有由插件自动开启且当前仍启用的 MCP server，并更新 state。
   * 用户手动开启的 server 不会被这里关闭。
   */
  function closeAutoServers() {
    try {
      const mcpConfig = readJson(cfg.mcpConfigPath, { version: 1, servers: [] });
      const servers = Array.isArray(mcpConfig.servers) ? mcpConfig.servers : [];
      let state = readJson(cfg.statePath, { version: 1, turns: 0, auto: {} });
      state = reconcileState(state, servers);
      let changed = false;
      for (const s of servers) {
        const auto = state.auto[s.serverName];
        if (auto && s.enabled) {
          s.enabled = false;
          state.auto[s.serverName] = { ...auto, lastKnown: false };
          changed = true;
        }
      }
      if (changed) {
        writeJson(cfg.mcpConfigPath, { version: 1, ...mcpConfig, servers });
        state.lastConfigWriteMs = fileMtimeMs(cfg.mcpConfigPath);
        writeJson(cfg.statePath, { version: 1, turns: Number(state.turns) || 0, auto: state.auto, manualWarned: state.manualWarned || {}, lastConfigWriteMs: state.lastConfigWriteMs });
        ctx.logger?.info?.('dsh-mcp-router: inactivity timeout (' + cfg.inactivityMs + 'ms), disabled auto MCP servers');
      }
    } catch (err) {
      ctx.logger?.warn?.('dsh-mcp-router: inactivity close failed: ' + (err && err.message || err));
    }
  }

  /** 启动或重置闲置关闭定时器；若有 agent 正在运行则顺延，避免打断任务。 */
  function armIdleTimer() {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      const busy = [...trackedAgents.values()].some(a => a && a.status === 'running');
      if (busy) { armIdleTimer(); return; }
      closeAutoServers();
    }, cfg.inactivityMs);
    if (typeof idleTimer.unref === 'function') idleTimer.unref();
  }

  ctx.effect(() => {
    armIdleTimer();
    return () => clearIdleTimer();
  }, 'mcp-router: inactivity timer');

  ctx.effect(() => ctx.tools.register({
    name: 'mcp_router_set_enabled',
    description: 'Enable or disable one MCP server by editing mcp-servers.json (hot-synced by dsh-mcp-manager). Only call after the user explicitly confirms.',
    parameters: {
      type: 'object',
      properties: {
        serverName: { type: 'string', description: 'MCP server name from mcp-servers.json' },
        enabled: { type: 'boolean', description: 'true to enable, false to disable' },
      },
      required: ['serverName', 'enabled'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    /** 工具实现：修改指定 MCP server 的 enabled，并清除它的自动管理归属。 */
    async execute(args) {
      const serverName = String(args && args.serverName || '');
      if (!serverName) throw new Error('serverName is required');
      return setServerEnabled(cfg, serverName, Boolean(args.enabled));
    },
  }), 'mcp-router: set_enabled tool');

  /**
   * 每轮 agent/pre-step 的核心流程：提取真实用户消息（跳过后台记忆会话）→ 关键词预筛候选 →
   * 大工具集 MCP 仅提示询问用户 → 普通候选需要时调用模型选择 → 应用自动启停 →
   * 注入手动开启但不匹配的 server 提示。
   */
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (!decision || decision.kind !== 'enter') return decision;
    const agent = payload && payload.agent;
    if (!agent) return decision;
    trackedAgents.set(agent.id || agent, agent);
    armIdleTimer();
    const text = extractTextFromUserMessages(decision.messages);
    if (!text) return decision;
    if (isBackgroundMemoryText(text)) return decision;
    const msgId = lastUserMessageId(decision.messages) || text;
    if (seenMsg.get(agent.id) === msgId) return decision;
    seenMsg.set(agent.id, msgId);
    const extra = [];

    try {
      const mcpConfig = readJson(cfg.mcpConfigPath, { version: 1, servers: [] });
      const servers = Array.isArray(mcpConfig.servers) ? mcpConfig.servers : [];
      if (!servers.length) return decision;
      let state = readJson(cfg.statePath, { version: 1, turns: 0, auto: {} });
      state = reconcileState(state, servers);
      if (isConfigExternallyChanged(cfg, state)) {
        state.auto = {};
        state.manualWarned = {};
        ctx.logger?.info?.('dsh-mcp-router: detected external mcp-servers.json change, cleared auto ownership');
      }
      keywordSyncer.sync(servers);
      const routes = readRoutes(cfg.routesPath);
      let chosen = [];
      let candidates = [];
      const confirmNames = new Set(Array.isArray(cfg.confirmEnableServers) ? cfg.confirmEnableServers : []);
      let gated = [];

      if (!isGreeting(text)) {
        gated = keywordGate(text, servers, routes);
        const autoGated = gated.filter(g => !confirmNames.has(g.server.serverName));
        candidates = autoGated.map(g => g.server.serverName);
        const candidateNames = new Set(candidates);
        if (candidates.length > 0) {
          try {
            const catalog = autoGated.map(g => '- ' + g.server.serverName + ': ' + serverHint(g.server.serverName, routes)).join('\n');
            const system = '你是 MCP 服务器路由器。规则：\n' +
              '1. 只有当用户消息明确请求使用某个 MCP server 对应领域的任务或工具时，才能选择该 server。\n' +
              '2. 只是提到、闲聊、总结、询问概念、元问题（如“刚才用了什么”“概览过程”“子智能体做了什么”）都不算，一律不选。\n' +
              '3. 候选列表已按领域关键词预筛；从中最多选 ' + cfg.maxServers + ' 个，拿不准就输出 []，宁缺毋滥。\n' +
              '4. 只输出 JSON 数组，例如 ["minecraft-modding"]；没有就输出 []。不要解释，不要 markdown 代码块。';
            const prompt = '候选 MCP server：\n' + catalog + '\n\n用户消息：\n' + text.slice(0, 2000);
            const out = await streamWithFallback(ctx.llm, cfg, 'dsh-mcp-router', {
              system,
              messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
              maxTokens: 120,
              temperature: 0,
            }, cfg.routerTimeoutMs, streamText);
            const parsed = parseServerNames(out, candidateNames, cfg.maxServers);
            chosen = parsed === null ? candidates.slice(0, cfg.maxServers) : parsed;
          } catch (err) {
            ctx.logger?.warn?.('dsh-mcp-router: llm route failed, fallback to keywords: ' + (err && err.message || err));
            chosen = candidates.slice(0, cfg.maxServers);
          }
        }
        const confirmHits = gated
          .filter(g => confirmNames.has(g.server.serverName) && !g.server.enabled)
          .map(g => g.server.serverName);
        if (confirmHits.length > 0) {
          let suggested = heavySuggested.get(agent.id);
          if (!suggested) { suggested = new Set(); heavySuggested.set(agent.id, suggested); }
          const fresh = confirmHits.filter(n => !suggested.has(n));
          for (const n of fresh) suggested.add(n);
          if (fresh.length > 0) {
            extra.push({
              id: randomUUID(),
              role: 'user',
              content: [{ type: 'text', text: '<system-reminder>\n检测到当前问题可能涉及 MCP 服务器：' + fresh.join(', ') + '。它们工具定义很大，插件不会自动开启。请在回复中简短告诉用户可能需要这些 MCP，并询问用户是否要手动开启；用户确认后才能调用 mcp_router_set_enabled 工具将其 enabled 设为 true，不要自行开启。若与当前问题无关，请忽略本提示。\n</system-reminder>' }],
              source: { kind: 'mcp-router-suggest' },
            });
          }
        }
      }

      const matchedNames = new Set([...gated.map(g => g.server.serverName), ...chosen]);
      const res = applyRouting(cfg, state, servers, chosen, matchedNames);
      if (res.changed || chosen.length) {
        ctx.logger?.info?.('dsh-mcp-router: candidates=[' + candidates.join(',') + '] chosen=[' + chosen.join(',') + '] enabled=[' + res.enabled.join(',') + '] changed=' + res.changed);
      }

      const mismatch = servers.filter(s => s.enabled && !state.auto[s.serverName] && !matchedNames.has(s.serverName)).map(s => s.serverName);
      if (mismatch.length > 0) {
        const unwarned = mismatch.filter(n => !state.manualWarned[n]);
        if (unwarned.length > 0) {
          for (const n of unwarned) state.manualWarned[n] = state.turns;
          writeJson(cfg.statePath, { version: 1, turns: state.turns, auto: state.auto, manualWarned: state.manualWarned, lastConfigWriteMs: state.lastConfigWriteMs });
          const hint = '<system-reminder>\n' +
            '检测到当前有用户手动开启、但与当前对话场景不匹配的 MCP 服务器：' + unwarned.join(', ') + '。\n' +
            '请在回复中简短提醒用户这些 MCP 服务器可能不相关，询问是否需要关闭；不要自行关闭。用户确认后，可调用 mcp_router_set_enabled 工具将对应 server 的 enabled 设为 false。\n' +
            '</system-reminder>';
          extra.push({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: hint }], source: { kind: 'mcp-router-hint' } });
        }
      }
    } catch (err) {
      ctx.logger?.warn?.('dsh-mcp-router: pre-step error: ' + (err && err.message || err));
    }
    const modelNotice = takeFallbackNotice('dsh-mcp-router');
    if (modelNotice) {
      extra.push({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: '<system-reminder>' + modelNotice + '</system-reminder>' }], source: { kind: 'plugin:dsh-mcp-router-model' } });
    }
    if (extra.length === 0) return decision;
    return { ...decision, messages: [...decision.messages, ...extra] };
  });
}

