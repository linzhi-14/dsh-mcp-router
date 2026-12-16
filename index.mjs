/**
 * dsh-mcp-router — 场景化 MCP server 自动开关插件
 *
 * 机制：
 *  - 每个用户消息轮次，先用关键词把候选 server 限定到命中领域，再让 deepseek-flash 从中挑选；
 *    关键词无命中则不调用模型。只改 $DSH_HOME/mcp-servers.json 的 enabled，由 dsh-mcp-manager 热同步。
 *  - 用户手动开启的 server 不自动关闭；若其与当前对话场景不匹配，通过注入提示让助手询问用户是否关闭，
 *    用户确认后助手可调用 mcp_router_set_enabled 工具关闭。
 *  - 自动开启的 auto server 连续 idleRounds(默认 5) 个用户轮次未命中，或对话结束后 inactivityMs(默认 120000) 内无新活动时关闭。
 *  - 闲聊/问候跳过路由；路由失败退回关键词候选。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const name = 'dsh-mcp-router';
export const inject = ['llm', 'tools'];

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

const DEFAULT_CONFIG = {
  enabled: true,
  provider: 'deepseek-account',
  model: 'deepseek-flash',
  maxServers: 3,
  idleRounds: 5,
  inactivityMs: 120000,
  routerTimeoutMs: 15000,
  mcpConfigPath: path.join(DSH_HOME, 'mcp-servers.json'),
  statePath: path.join(DSH_HOME, 'mcp-router-state.json'),
  routesPath: path.join(DSH_HOME, 'mcp-routes.json'),
};

const BUILTIN_HINTS = {
  aseprite_ai: 'Aseprite 像素画绘制、动画帧、导出',
  'blockbench-mcp': 'Blockbench 建模、方块模型、纹理',
  'besson-tutorials': 'Minecraft 模组开发教程查询（Fabric/Forge/NeoForge）',
  'minecraft-modding': 'Minecraft 模组开发（方块、物品、事件、数据生成）',
  rea: '逆向工程、二进制/APK/JavaScript 分析、反编译',
  frida: 'Frida 动态插桩、Hook、Android/iOS 应用运行分析',
};

// 关键词预筛：只有命中这些词的 server 才会进入 LLM 候选，防止"概览/总结/子智能体"之类被误判。
const BUILTIN_KEYWORDS = {
  aseprite_ai: ['aseprite', '像素画', '像素风', '像素小人', '像素鲸鱼', 'pixel art', 'sprite', '精灵图', '动画帧', '帧动画', 'tilemap', '调色板'],
  'blockbench-mcp': ['blockbench', 'bbmodel', '方块模型', '3d模型', '建模', '模型制作', 'cubecraft', 'uv展开', '贴图画笔'],
  'besson-tutorials': ['besson', '北山', '教程站', 'tutorials', '模组教程', 'mc教程', 'beishanair', '教程查询'],
  'minecraft-modding': ['minecraft', '我的世界', 'mc模组', '模组开发', '模组', 'mod开发', 'neoforge', 'fabric', 'forge', 'mixin', '数据生成', '数据生成器', '方块', '物品', '实体', '方块实体', '注册表', 'registry', 'biome', '生物群系', '附魔', '粒子', '战利品表', '配方', 'advancement', '事件订阅', '类映射'],
  rea: ['逆向', '反编译', '反汇编', '二进制分析', 'apk分析', 'apk', 'ghidra', 'ida', 'hopper', 'x86', 'arm64', 'so文件', 'decompile', 'disassemble', '二进制', '静态分析', '漏洞分析', '固件'],
  frida: ['frida', '动态插桩', '插桩', 'hook', '脱壳', '抓包', 'android应用', 'ios应用', '动态分析', 'ssl pinning', '绕过检测', '注入'],
};

const GREETING_RE = /^(你好|您好|嗨|哈喽|哈喽呀|在吗|在不在|嗯+|哦+|好的|好|谢谢|多谢|ok|okay|thanks|thank you|hi|hello|hey|早|早上好|晚上好|晚安)[啊呀呢吧哦喔~～!！。.,，?？\s]*$/i;

function isGreeting(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (t.length > 24) return false;
  return GREETING_RE.test(t);
}

function isRealUserMessage(m) {
  // 只认真正的用户输入；system-reminder / 插件注入虽然也是 role=user，但 source.kind 不同或缺失
  return Boolean(m && m.role === 'user' && m.source && m.source.kind === 'user');
}

function extractTextFromUserMessages(messages) {
  const userMsgs = (messages || []).filter(isRealUserMessage);
  return userMsgs.map(m => (m.content || []).map(b => (b && b.type === 'text' && typeof b.text === 'string') ? b.text : '').join('')).join('\n').trim();
}

function lastUserMessageId(messages) {
  const userMsgs = (messages || []).filter(isRealUserMessage);
  const last = userMsgs[userMsgs.length - 1];
  return last ? (last.id || null) : null;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function fileMtimeMs(file) {
  try { return fs.statSync(file).mtimeMs; } catch { return 0; }
}

function isConfigExternallyChanged(cfg, state) {
  const mtime = fileMtimeMs(cfg.mcpConfigPath);
  if (!mtime) return false;
  const last = Number(state.lastConfigWriteMs);
  if (Number.isFinite(last) && last > 0) return mtime > last + 1;
  const stateMtime = fileMtimeMs(cfg.statePath);
  return stateMtime > 0 && mtime > stateMtime + 1;
}

function readRoutes(routesPath) {
  const raw = readJson(routesPath, null);
  const arr = raw && (Array.isArray(raw) ? raw : raw.servers);
  const map = new Map();
  if (Array.isArray(arr)) {
    for (const r of arr) {
      if (r && typeof r.serverName === 'string') {
        map.set(r.serverName, {
          description: String(r.description || ''),
          keywords: Array.isArray(r.keywords) ? r.keywords.map(String) : [],
        });
      }
    }
  }
  return map;
}

function keywordsFor(serverName, routes) {
  const set = new Set((BUILTIN_KEYWORDS[serverName] || []).map(k => String(k).toLowerCase()));
  const route = routes.get(serverName);
  if (route) for (const k of route.keywords) if (k) set.add(String(k).toLowerCase());
  return [...set];
}

function serverHint(serverName, routes) {
  const route = routes.get(serverName);
  const parts = [];
  if (route && route.description) parts.push(route.description);
  if (!parts.length && BUILTIN_HINTS[serverName]) parts.push(BUILTIN_HINTS[serverName]);
  if (route && route.keywords.length) parts.push('关键词: ' + route.keywords.join(','));
  return parts.join(' | ') || serverName;
}

function keywordGate(text, servers, routes) {
  const lower = String(text || '').toLowerCase();
  const hits = [];
  for (const s of servers) {
    const matched = keywordsFor(s.serverName, routes).filter(k => k.length >= 2 && lower.includes(k));
    if (matched.length) hits.push({ server: s, matched });
  }
  return hits;
}

async function streamText(llm, opts, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('router timeout')), timeoutMs);
  try {
    let text = '';
    const stream = llm.stream({ ...opts, signal: controller.signal });
    for await (const chunk of stream) {
      if (!chunk) continue;
      if (chunk.type === 'text-delta') text += chunk.text || '';
      if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind;
        if (kind === 'error' || kind === 'aborted') {
          throw new Error('router llm finish ' + kind + ': ' + (chunk.reason?.failure?.message || kind));
        }
      }
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function parseServerNames(text, validNames, maxServers) {
  if (!text) return null;
  let raw = null;
  const m = String(text).match(/\[[\s\S]*?\]/);
  if (m) { try { raw = JSON.parse(m[0]); } catch {} }
  if (!Array.isArray(raw)) {
    const m2 = String(text).match(/\{[\s\S]*?\}/);
    if (m2) {
      try {
        const obj = JSON.parse(m2[0]);
        if (Array.isArray(obj.servers)) raw = obj.servers;
      } catch {}
    }
  }
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const item of raw) {
    const n = typeof item === 'string' ? item : (item && typeof item.name === 'string' ? item.name : '');
    if (!n || !validNames.has(n) || out.includes(n)) continue;
    out.push(n);
    if (out.length >= maxServers) break;
  }
  return out;
}

function reconcileState(state, servers) {
  if (!state.auto || typeof state.auto !== 'object') state.auto = {};
  if (!state.manualWarned || typeof state.manualWarned !== 'object') state.manualWarned = {};
  const byName = new Map(servers.map(s => [s.serverName, s]));
  for (const [name, info] of Object.entries(state.auto)) {
    const server = byName.get(name);
    if (!server) { delete state.auto[name]; continue; }
    if (Boolean(server.enabled) !== Boolean(info.lastKnown)) {
      delete state.auto[name];
    }
  }
  return state;
}

function applyRouting(cfg, state, servers, chosen, matchedNames) {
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
      } else if (s.enabled) {
        // 用户手动开启：不自动改动
      } else {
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

  // 手动开启且场景不匹配的 server：记录待提示，匹配后清除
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

function setServerEnabled(cfg, serverName, enabled) {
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

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  if (!cfg.enabled) return;
  ctx.logger?.info?.('dsh-mcp-router: loaded (provider=' + cfg.provider + ', model=' + cfg.model + ', idleRounds=' + cfg.idleRounds + ', inactivityMs=' + cfg.inactivityMs + ')');

  const seenMsg = new Map();
  const trackedAgents = new Map();
  let idleTimer = null;
  let lastActivityAt = Date.now();

  function clearIdleTimer() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  }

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
    async execute(args) {
      const serverName = String(args && args.serverName || '');
      if (!serverName) throw new Error('serverName is required');
      return setServerEnabled(cfg, serverName, Boolean(args.enabled));
    },
  }), 'mcp-router: set_enabled tool');

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (!decision || decision.kind !== 'enter') return decision;
    const agent = payload && payload.agent;
    if (!agent) return decision;
    trackedAgents.set(agent.id || agent, agent);
    lastActivityAt = Date.now();
    armIdleTimer();
    const text = extractTextFromUserMessages(decision.messages);
    if (!text) return decision;
    const msgId = lastUserMessageId(decision.messages) || text;
    if (seenMsg.get(agent.id) === msgId) return decision;
    seenMsg.set(agent.id, msgId);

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
      const routes = readRoutes(cfg.routesPath);
      let chosen = [];
      let candidates = [];

      if (!isGreeting(text)) {
        const gated = keywordGate(text, servers, routes);
        candidates = gated.map(g => g.server.serverName);
        const candidateNames = new Set(candidates);
        if (candidates.length > 0) {
          try {
            const catalog = gated.map(g => '- ' + g.server.serverName + ': ' + serverHint(g.server.serverName, routes)).join('\n');
            const system = '你是 MCP 服务器路由器。规则：\n' +
              '1. 只有当用户消息明确请求使用某个 MCP server 对应领域的任务或工具时，才能选择该 server。\n' +
              '2. 只是提到、闲聊、总结、询问概念、元问题（如“刚才用了什么”“概览过程”“子智能体做了什么”）都不算，一律不选。\n' +
              '3. 候选列表已按领域关键词预筛；从中最多选 ' + cfg.maxServers + ' 个，拿不准就输出 []，宁缺毋滥。\n' +
              '4. 只输出 JSON 数组，例如 ["minecraft-modding"]；没有就输出 []。不要解释，不要 markdown 代码块。';
            const prompt = '候选 MCP server：\n' + catalog + '\n\n用户消息：\n' + text.slice(0, 2000);
            const out = await streamText(ctx.llm, {
              provider: cfg.provider,
              model: cfg.model,
              system,
              messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
              maxTokens: 120,
              temperature: 0,
            }, cfg.routerTimeoutMs);
            const parsed = parseServerNames(out, candidateNames, cfg.maxServers);
            chosen = parsed === null ? candidates.slice(0, cfg.maxServers) : parsed;
          } catch (err) {
            ctx.logger?.warn?.('dsh-mcp-router: llm route failed, fallback to keywords: ' + (err && err.message || err));
            chosen = candidates.slice(0, cfg.maxServers);
          }
        }
      }

      const matchedNames = new Set([...candidates, ...chosen]);
      const res = applyRouting(cfg, state, servers, chosen, matchedNames);
      if (res.changed || chosen.length) {
        ctx.logger?.info?.('dsh-mcp-router: candidates=[' + candidates.join(',') + '] chosen=[' + chosen.join(',') + '] enabled=[' + res.enabled.join(',') + '] changed=' + res.changed);
      }

      // 手动开启但不匹配当前场景的 server：注入确认提示（不自动关闭；纯问候也要提示）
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
          const hintMsg = { id: randomUUID(), role: 'user', content: [{ type: 'text', text: hint }], source: { kind: 'mcp-router-hint' } };
          return { ...decision, messages: [...decision.messages, hintMsg] };
        }
      }
    } catch (err) {
      ctx.logger?.warn?.('dsh-mcp-router: pre-step error: ' + (err && err.message || err));
    }
    return decision;
  });

  ctx.effect(() => {
    const timer = setInterval(() => {
      for (const [id] of trackedAgents) {
        if (seenMsg.size > 200) break;
      }
    }, 60 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, 'mcp-router: cleanup');
}
