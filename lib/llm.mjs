/**
 * 调用流式 LLM 并收集完整文本；超时通过 AbortController 中止，
 * finish 为 error/aborted 时抛出异常。
 */
export async function streamText(llm, opts, timeoutMs) {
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

/**
 * 解析路由模型输出的 server 名数组，只接受 validNames 中的名字并去重、限流。
 * 解析失败返回 null（由调用方决定回退策略）。
 */
export function parseServerNames(text, validNames, maxServers) {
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

/** 解析关键词生成模型输出的 JSON 对象/数组，返回 { description, keywords } 或 null。 */
export function parseKeywordObject(text) {
  if (!text) return null;
  let raw = null;
  const m = String(text).match(/\{[\s\S]*\}/);
  if (m) { try { raw = JSON.parse(m[0]); } catch {} }
  if (!raw) {
    const a = String(text).match(/\[[\s\S]*?\]/);
    if (a) { try { const arr = JSON.parse(a[0]); if (Array.isArray(arr)) raw = { keywords: arr }; } catch {} }
  }
  if (!raw || typeof raw !== 'object') return null;
  const keywords = Array.isArray(raw.keywords)
    ? raw.keywords.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean)
    : [];
  return { description: typeof raw.description === 'string' ? raw.description.trim() : '', keywords };
}
