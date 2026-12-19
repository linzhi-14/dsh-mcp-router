import { readLocalModels, readSelection, readModelStatus, writeSelection, resolveModelChain } from './model.mjs';

/** 写 JSON 响应。 */
function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

/** 读取请求体 JSON（上限 64KB）。 */
async function readBody(req) {
  let s = '';
  for await (const chunk of req) {
    s += chunk;
    if (s.length > 65536) throw new Error('body too large');
  }
  return s ? JSON.parse(s) : {};
}

/** 无 Connection 服务时的兜底：仅允许回环地址与回环 Host。 */
function loopbackDenied(req) {
  const addr = req.socket && req.socket.remoteAddress || '';
  if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(addr)) return true;
  const host = String(req.headers && req.headers.host || '').split(':')[0];
  return !(host === '127.0.0.1' || host === 'localhost' || host === '[::1]');
}

/**
 * 注册插件详情页“路由模型”接口：GET 返回本地模型列表/当前选择/最近状态，
 * POST 校验并保存 {provider, model} 到侧车。
 */
export function registerModelRoutes(ctx, pluginId, cfg) {
  const ws = typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer;
  if (!ws || typeof ws.register !== 'function') return;
  const connOf = () => (typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection);
  ctx.effect(() => ws.register({
    kind: 'exact',
    path: '/api/' + pluginId + '/model',
    handler: async (req, res) => {
      try {
        const c = connOf();
        const rejection = c && typeof c.requestRejection === 'function' ? c.requestRejection(req) : (loopbackDenied(req) ? 403 : undefined);
        if (rejection !== undefined && rejection !== null && rejection !== false) {
          sendJson(res, rejection || 403, { ok: false, error: 'unauthorized' });
          return;
        }
        if (req.method === 'GET') {
          const selected = readSelection(pluginId) || { provider: cfg.provider, model: cfg.model };
          sendJson(res, 200, { ok: true, models: readLocalModels(), selected, effective: resolveModelChain(cfg, pluginId)[0], status: readModelStatus(pluginId) });
          return;
        }
        if (req.method === 'POST') {
          const body = await readBody(req);
          const provider = String(body && body.provider || '');
          const model = String(body && body.model || '');
          const list = readLocalModels();
          if (!provider || !model || !list.some(m => m.provider === provider && m.model === model)) {
            sendJson(res, 400, { ok: false, error: 'model not in local list' });
            return;
          }
          writeSelection(pluginId, provider, model);
          sendJson(res, 200, { ok: true, models: list, selected: { provider, model }, effective: { provider, model }, status: readModelStatus(pluginId) });
          return;
        }
        sendJson(res, 405, { ok: false, error: 'method not allowed' });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err && err.message || String(err) });
      }
    },
  }), pluginId + ': model route');
}
