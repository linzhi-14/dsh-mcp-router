import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './config.mjs';

export const BUILTIN_HINTS = {
  aseprite_ai: 'Aseprite 像素画绘制、动画帧、导出',
  'blockbench-mcp': 'Blockbench 建模、方块模型、纹理',
  'besson-tutorials': 'Minecraft 模组开发教程查询（Fabric/Forge/NeoForge）',
  'minecraft-modding': 'Minecraft 模组开发（方块、物品、事件、数据生成）',
  rea: '逆向工程、二进制/APK/JavaScript 分析、反编译',
  frida: 'Frida 动态插桩、Hook、Android/iOS 应用运行分析',
};

export const BUILTIN_KEYWORDS = {
  aseprite_ai: ['aseprite', '像素画', '像素风', '像素小人', '像素鲸鱼', 'pixel art', 'sprite', '精灵图', '动画帧', '帧动画', 'tilemap', '调色板'],
  'blockbench-mcp': ['blockbench', 'bbmodel', '方块模型', '3d模型', '建模', '模型制作', 'cubecraft', 'uv展开', '贴图画笔'],
  'besson-tutorials': ['besson', '北山', '教程站', 'tutorials', '模组教程', 'mc教程', 'beishanair', '教程查询'],
  'minecraft-modding': ['minecraft', '我的世界', 'mc模组', '模组开发', '模组', 'mod开发', 'neoforge', 'fabric', 'forge', 'mixin', '数据生成', '数据生成器', '方块', '物品', '实体', '方块实体', '注册表', 'registry', 'biome', '生物群系', '附魔', '粒子', '战利品表', '配方', 'advancement', '事件订阅', '类映射'],
  rea: ['逆向', '反编译', '反汇编', '二进制分析', 'apk分析', 'apk', 'ghidra', 'ida', 'hopper', 'x86', 'arm64', 'so文件', 'decompile', 'disassemble', '二进制', '静态分析', '漏洞分析', '固件'],
  frida: ['frida', '动态插桩', '插桩', 'hook', '脱壳', '抓包', 'android应用', 'ios应用', '动态分析', 'ssl pinning', '绕过检测'],
};

/** 若 routes 文件不存在则创建空骨架 { version, updatedAt, servers: [] }。 */
export function ensureRoutesFile(routesPath) {
  if (fs.existsSync(routesPath)) return;
  fs.mkdirSync(path.dirname(routesPath), { recursive: true });
  writeJsonAtomic(routesPath, { version: 1, updatedAt: new Date().toISOString(), servers: [] });
}

/** 读取 routes 文档并统一为对象格式；文件损坏或结构非法时返回 null。 */
export function loadRoutesDoc(routesPath) {
  if (!fs.existsSync(routesPath)) {
    ensureRoutesFile(routesPath);
  }
  try {
    const doc = JSON.parse(fs.readFileSync(routesPath, 'utf8'));
    if (Array.isArray(doc)) return { version: 1, servers: doc };
    if (doc && Array.isArray(doc.servers)) return doc;
    return null;
  } catch {
    return null;
  }
}

/** 把 routes 文件解析成 Map<serverName, {description, keywords}> 供路由使用。 */
export function readRoutes(routesPath) {
  const doc = loadRoutesDoc(routesPath);
  const map = new Map();
  if (!doc) return map;
  for (const r of doc.servers) {
    if (r && typeof r.serverName === 'string') {
      map.set(r.serverName, {
        description: String(r.description || ''),
        keywords: Array.isArray(r.keywords) ? r.keywords.map(String) : [],
      });
    }
  }
  return map;
}

/** 合并内置关键词与 routes 中的关键词，返回小写去重后的关键词数组。 */
export function keywordsFor(serverName, routes) {
  const set = new Set((BUILTIN_KEYWORDS[serverName] || []).map(k => String(k).toLowerCase()));
  const route = routes.get(serverName);
  if (route) for (const k of route.keywords) if (k) set.add(String(k).toLowerCase());
  return [...set];
}

/** 生成给路由模型看的 server 描述（含关键词），优先使用 routes 描述，其次内置描述。 */
export function serverHint(serverName, routes) {
  const route = routes.get(serverName);
  const parts = [];
  if (route && route.description) parts.push(route.description);
  if (!parts.length && BUILTIN_HINTS[serverName]) parts.push(BUILTIN_HINTS[serverName]);
  if (route && route.keywords.length) parts.push('关键词: ' + route.keywords.join(','));
  return parts.join(' | ') || serverName;
}

/** 用关键词预筛：返回在用户文本中命中至少一个关键词的 server 及命中词列表；纯英文数字关键词按整词匹配。 */
export function keywordGate(text, servers, routes) {
  const lower = String(text || '').toLowerCase();
  const hits = [];
  for (const s of servers) {
    const matched = keywordsFor(s.serverName, routes).filter(k => {
      if (k.length < 2) return false;
      if (/^[a-z0-9]+$/i.test(k)) return new RegExp('\\b' + k + '\\b', 'i').test(lower);
      return lower.includes(k);
    });
    if (matched.length) hits.push({ server: s, matched });
  }
  return hits;
}

const SECRET_RE = /key|token|secret|password|passwd|auth|credential/i;

/** 脱敏单个启动参数：丢弃疑似密钥、去掉 URL 用户信息、绝对路径只保留文件名。 */
function safeArg(arg) {
  let s = String(arg || '').trim();
  if (!s || s.length > 140) return '';
  if (SECRET_RE.test(s)) return '';
  if (/^https?:\/\//i.test(s)) {
    try { const u = new URL(s); return u.hostname + u.pathname; } catch { return ''; }
  }
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith('/') || s.startsWith('~/')) {
    return path.basename(s.replace(/[\\/]+$/, ''));
  }
  return s;
}

/**
 * 从 mcp-servers.json 的 server 条目提取脱敏元数据（名称、传输、命令、参数、地址），
 * 不包含 env，供兜底关键词和模型生成关键词使用。
 */
export function mcpMeta(server) {
  const name = String(server.serverName || '');
  const values = [name];
  const lines = ['名称: ' + name];
  if (server.transport) lines.push('传输: ' + server.transport);
  if (server.command) {
    const cmd = path.basename(String(server.command).replace(/\\/g, '/'));
    lines.push('命令: ' + cmd);
    values.push(cmd);
  }
  if (Array.isArray(server.args)) {
    const args = server.args.map(safeArg).filter(Boolean).slice(0, 12);
    if (args.length) { lines.push('参数: ' + args.join(' ')); values.push(...args); }
  }
  if (server.url) {
    const u = safeArg(server.url);
    if (u) { lines.push('地址: ' + u); values.push(u); }
  }
  return { description: lines.join('；'), keywordText: values.join(' '), text: lines.join('\n') };
}
