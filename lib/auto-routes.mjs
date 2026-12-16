import crypto from 'node:crypto';
import { loadRoutesDoc, ensureRoutesFile, mcpMeta, BUILTIN_KEYWORDS } from './catalog.mjs';
import { writeJsonAtomic } from './config.mjs';
import { streamText, parseKeywordObject } from './llm.mjs';

const STOP = new Set(['the','a','an','and','or','for','with','use','when','you','this','that','these','those','is','are','to','of','in','on','by','from','as','at','it','be','will','should','can','if','not','do','does','what','how','your','their','they','them','into','about','has','have','one','more','each','also','any','all','than','then','there','here','so','but','no','yes','my','we','our','its','was','were','been','being','which','who','whom','only','just','very','via','per','using','used','cmd','exe','npx','node','serve','run','mcp','server','tool','tools','name','transport','command','args','url']);

/** 从 server 名称与脱敏元数据中提取本地兜底关键词（无需模型即可立即路由）。 */
export function fallbackKeywords(name, text) {
  const out = [];
  /** 把规范化后的关键词去重加入结果数组。 */
  const add = (v) => {
    const k = String(v || '').trim().toLowerCase();
    if (k.length >= 2 && k.length <= 40 && !out.includes(k)) out.push(k);
  };
  const rawName = String(name || '').toLowerCase();
  add(rawName);
  for (const seg of rawName.split(/[^a-z0-9\u4e00-\u9fff]+/)) add(seg);
  const input = String(text || '');
  for (const m of input.matchAll(/[A-Za-z][A-Za-z0-9+#._-]{1,}/g)) {
    const w = m[0].toLowerCase().replace(/^[-_]+|[-_]+$/g, '');
    if (!STOP.has(w) && !/^[0-9]+$/.test(w)) add(w);
  }
  for (const p of input.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    add(p);
    for (let i = 0; i + 2 <= p.length && out.length < 32; i++) add(p.slice(i, i + 2));
  }
  return out.slice(0, 32);
}

/** 合并模型生成词与兜底词，按忽略大小写去重并限制数量。 */
function mergeKeywords(generated, fallback) {
  const out = [];
  /** 把规范化后的关键词去重加入结果数组。 */
  const add = (v) => {
    const k = String(v || '').trim();
    if (k.length < 2 || k.length > 60) return;
    if (!out.some(x => x.toLowerCase() === k.toLowerCase())) out.push(k);
  };
  for (const k of generated || []) add(k);
  for (const k of fallback || []) add(k);
  return out.slice(0, 32);
}

const SYSTEM = '你是 MCP 服务器关键词生成器。根据给出的服务器名称和启动元数据，生成用于判断用户任务是否与该 MCP 相关的关键词。要求：只输出 JSON 对象，格式为 {"description":"一句中文描述","keywords":["关键词1","关键词2"]}；keywords 10-18 个，中英文关键术语混合，避免过于宽泛的词（如工具、任务、服务、插件）；不要解释，不要 markdown 代码块。';

/**
 * 创建 MCP 关键词同步器：确保 routes 文件存在，为新出现的非内置 server 立即写入兜底词，
 * 再后台调用模型生成关键词/描述并原子写回；手写条目不会被覆盖。
 */
export function createMcpKeywordSyncer(ctx, cfg, routesPath) {
  const pending = new Set();
  const failedUntil = new Map();
  ensureRoutesFile(routesPath);

  /** 把单个 server 的关键词生成加入后台队列；同一 server 去重，失败后 5 分钟内不重试。 */
  function schedule(item) {
    if (!cfg.autoGenerateKeywords) return;
    if (pending.has(item.name)) return;
    const until = failedUntil.get(item.name);
    if (until && Date.now() < until) return;
    pending.add(item.name);
    Promise.resolve().then(async () => {
      try {
        const prompt = '服务器名称：' + item.name + '\n元数据：\n' + item.meta.text.slice(0, 2000);
        const out = await streamText(ctx.llm, {
          provider: cfg.provider,
          model: cfg.model,
          system: SYSTEM,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
          maxTokens: 300,
          temperature: 0.2,
        }, cfg.keywordTimeoutMs || cfg.routerTimeoutMs);
        const parsed = parseKeywordObject(out);
        if (!parsed || parsed.keywords.length === 0) throw new Error('invalid keyword JSON');
        const fallback = fallbackKeywords(item.name, item.meta.keywordText);
        const keywords = mergeKeywords(parsed.keywords, fallback);
        const doc = loadRoutesDoc(routesPath);
        if (!doc) return;
        const list = Array.isArray(doc.servers) ? doc.servers : (doc.servers = []);
        const idx = list.findIndex(r => r && r.serverName === item.name);
        const generated = {
          serverName: item.name,
          description: parsed.description || (idx >= 0 ? list[idx].description : '') || item.meta.description,
          keywords,
          source: 'auto',
          metaHash: item.hash,
          generatedAt: new Date().toISOString(),
        };
        if (idx >= 0) {
          const cur = list[idx];
          if (cur.source !== 'auto' && cur.source !== 'heuristic') return;
          list[idx] = { ...cur, ...generated };
        } else {
          list.push(generated);
        }
        writeJsonAtomic(routesPath, { ...doc, version: doc.version || 1, updatedAt: new Date().toISOString(), servers: list });
        ctx.logger?.info?.('dsh-mcp-router: auto-generated keywords for ' + item.name + ' (' + keywords.length + ')');
      } catch (err) {
        failedUntil.set(item.name, Date.now() + 5 * 60 * 1000);
        ctx.logger?.warn?.('dsh-mcp-router: keyword generation failed for ' + item.name + ': ' + (err && err.message || err));
      } finally {
        pending.delete(item.name);
      }
    });
  }

  /** 同步当前 server 列表：补齐缺失/变化的 routes，必要时触发后台关键词生成。 */
  function sync(servers) {
    try {
      ensureRoutesFile(routesPath);
      const doc = loadRoutesDoc(routesPath);
      if (!doc) return;
      const list = Array.isArray(doc.servers) ? doc.servers : (doc.servers = []);
      const byName = new Map(list.filter(r => r && typeof r.serverName === 'string').map(r => [r.serverName, r]));
      let dirty = false;
      const work = [];
      for (const server of servers || []) {
        const name = String(server && server.serverName || '');
        if (!name) continue;
        if (BUILTIN_KEYWORDS[name] && BUILTIN_KEYWORDS[name].length) continue;
        const meta = mcpMeta(server);
        const hash = crypto.createHash('sha1').update(meta.text).digest('hex').slice(0, 12);
        const existing = byName.get(name);
        if (existing && existing.source !== 'auto' && existing.source !== 'heuristic') continue;
        if (!existing) {
          const entry = { serverName: name, description: meta.description, keywords: fallbackKeywords(name, meta.keywordText), source: 'heuristic', metaHash: hash };
          list.push(entry); byName.set(name, entry); dirty = true;
        }
        if (!existing || existing.source !== 'auto' || existing.metaHash !== hash) {
          if (existing && existing.source === 'heuristic' && existing.metaHash !== hash) {
            existing.description = meta.description;
            existing.keywords = fallbackKeywords(name, meta.keywordText);
            existing.metaHash = hash;
            dirty = true;
          }
          work.push({ name, meta, hash });
        }
      }
      if (dirty) writeJsonAtomic(routesPath, { ...doc, version: doc.version || 1, updatedAt: new Date().toISOString(), servers: list });
      for (const item of work) schedule(item);
    } catch (err) {
      ctx.logger?.warn?.('dsh-mcp-router: route sync failed: ' + (err && err.message || err));
    }
  }

  return { sync };
}
