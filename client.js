window.__ModuleLoader__.load({
  id: "dsh-mcp-router",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    let React = require("react");
    const h = React.createElement;
    const PLUGIN_ID = "dsh-mcp-router";
    const CSS = `
.dsh-model-card{box-sizing:border-box;margin:14px 0;padding:18px 20px;border-radius:16px;border:1px solid rgba(255,255,255,.12);background:linear-gradient(145deg,rgba(255,255,255,.08),rgba(255,255,255,.03));box-shadow:0 8px 24px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:10px;color:inherit;font-family:inherit}
.dsh-model-card .mc-title{font-size:15px;font-weight:600;letter-spacing:.2px}
.dsh-model-card .mc-desc{font-size:12px;opacity:.65;line-height:1.5}
.dsh-model-card .mc-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsh-model-card .mc-picker{position:relative;min-width:300px;max-width:100%;flex:1 1 300px}
.dsh-model-card .mc-trigger{width:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.25);color:inherit;font-size:13px;cursor:pointer;text-align:left;transition:border-color .18s ease,box-shadow .18s ease,background-color .18s ease}
.dsh-model-card .mc-trigger:hover{border-color:rgba(180,160,255,.55);background:rgba(0,0,0,.32);transform:none;box-shadow:none}
.dsh-model-card .mc-trigger.open{border-color:#a78bfa;box-shadow:0 0 0 3px rgba(167,139,250,.22)}
.dsh-model-card .mc-trigger .mc-caret{flex:none;width:10px;height:10px;border-right:2px solid #bfa8ff;border-bottom:2px solid #bfa8ff;transform:rotate(45deg) translateY(-2px);transition:transform .18s ease}
.dsh-model-card .mc-trigger.open .mc-caret{transform:rotate(-135deg) translateY(-2px)}
.dsh-model-card .mc-trigger-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-model-card .mc-menu{position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:50;max-height:300px;overflow:auto;padding:6px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:rgba(24,22,38,.97);backdrop-filter:blur(14px);box-shadow:0 14px 36px rgba(0,0,0,.45);animation:mc-pop .16s ease-out}
@keyframes mc-pop{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:translateY(0)}}
.dsh-model-card .mc-group{padding:8px 10px 4px;font-size:11px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;opacity:.5}
.dsh-model-card .mc-option{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:none;background:transparent;color:inherit;font-size:13px;text-align:left;cursor:pointer;transition:background .14s ease,color .14s ease}
.dsh-model-card .mc-option{transform:none!important;box-shadow:none!important;border:1px solid transparent}
.dsh-model-card .mc-option:hover{background:rgba(167,139,250,.18);transform:none;box-shadow:none;border-color:transparent}
.dsh-model-card .mc-option:active{transform:none!important}
.dsh-model-card .mc-option.selected{background:linear-gradient(135deg,rgba(139,92,246,.35),rgba(217,70,239,.28));color:#fff;font-weight:600}
.dsh-model-card .mc-option .mc-check{opacity:0;font-size:12px}
.dsh-model-card .mc-option.selected .mc-check{opacity:1}
.dsh-model-card button{appearance:none;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:inherit;font-size:13px;padding:9px 16px;border-radius:10px;cursor:pointer;transition:transform .16s ease,background .16s ease,border-color .16s ease,box-shadow .16s ease}
.dsh-model-card button:hover{background:rgba(255,255,255,.15);border-color:rgba(255,255,255,.28);transform:translateY(-1px)}
.dsh-model-card button:active{transform:translateY(0) scale(.98)}
.dsh-model-card button.mc-primary{border-color:transparent;background:linear-gradient(135deg,#8b5cf6,#d946ef);color:#fff;font-weight:600;box-shadow:0 4px 14px rgba(139,92,246,.35)}
.dsh-model-card button.mc-primary:hover{background:linear-gradient(135deg,#7c4ff0,#e14bff);box-shadow:0 6px 18px rgba(139,92,246,.5)}
.dsh-model-card .mc-error{font-size:12px;color:#ff7b7b}
.dsh-model-card .mc-status{font-size:12px;opacity:.75}
.dsh-model-card .mc-badge{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;background:rgba(245,158,11,.22);color:#fbbf24}
`;
    function parseJsonResponse(r) {
      return r.text().then(txt => {
        let j = null;
        try { j = JSON.parse(txt); } catch {}
        if (!j) throw new Error('接口返回 ' + r.status + '：' + String(txt || '').slice(0, 80));
        if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    }
    function ModelCard() {
      const [state, setState] = React.useState({ loading: true, models: [], selected: null, status: null, error: null });
      const [choice, setChoice] = React.useState("");
      const [open, setOpen] = React.useState(false);
      const [saved, setSaved] = React.useState(false);
      const pickerRef = React.useRef(null);
      const load = async () => {
        try {
          const r = await fetch("/api/" + PLUGIN_ID + "/model", { credentials: "same-origin" });
          const j = await parseJsonResponse(r);
          const sel = j.selected ? j.selected.provider + "/" + j.selected.model : "";
          setState({ loading: false, models: j.models || [], selected: j.selected, status: j.status || null, error: null });
          setChoice(sel);
        } catch (e) { setState(s => ({ ...s, loading: false, error: e.message || String(e) })); }
      };
      React.useEffect(() => { load(); }, []);
      React.useEffect(() => {
        if (!open) return;
        const onDocClick = (ev) => { if (pickerRef.current && !pickerRef.current.contains(ev.target)) setOpen(false); };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
      }, [open]);
      const save = async () => {
        const m = (state.models || []).find(x => x.id === choice);
        if (!m) return;
        try {
          const r = await fetch("/api/" + PLUGIN_ID + "/model", {
            method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ provider: m.provider, model: m.model }),
          });
          const j = await parseJsonResponse(r);
          setState(s => ({ ...s, selected: j.selected, models: j.models || s.models, error: null }));
          setChoice(j.selected.provider + "/" + j.selected.model);
          setSaved(true);
          setTimeout(() => setSaved(false), 1500);
        } catch (e) { setState(s => ({ ...s, error: e.message || String(e) })); }
      };
      const groups = {};
      for (const m of state.models || []) {
        if (!groups[m.provider]) groups[m.provider] = [];
        groups[m.provider].push(m);
      }
      const selectedModel = (state.models || []).find(m => m.id === choice);
      const triggerLabel = selectedModel ? (selectedModel.label || selectedModel.model) : (choice || '选择模型');
      const menu = open ? h('div', { className: 'mc-menu' },
        ...Object.keys(groups).flatMap(p => [
          h('div', { key: 'g-' + p, className: 'mc-group' }, p),
          ...groups[p].map(m => h('button', {
            key: m.id, type: 'button',
            className: 'mc-option' + (m.id === choice ? ' selected' : ''),
            onClick: () => { setChoice(m.id); setOpen(false); },
          }, h('span', null, m.label || m.model), h('span', { className: 'mc-check' }, '✓')))
        ])
      ) : null;
      const picker = h('div', { className: 'mc-picker', ref: pickerRef },
        h('button', { type: 'button', className: 'mc-trigger' + (open ? ' open' : ''), onClick: () => setOpen(o => !o) },
          h('span', { className: 'mc-trigger-text' }, triggerLabel),
          h('span', { className: 'mc-caret' })
        ),
        menu
      );
      const controls = h('div', { className: 'mc-row' },
        picker,
        h('button', { className: 'mc-primary', onClick: save, type: 'button' }, saved ? '已保存 ✓' : '保存'),
        h('button', { onClick: load, type: 'button' }, '刷新列表')
      );
      const status = state.status;
      const statusEl = status ? h('div', { className: 'mc-status' },
        status.used ? ('最近调用：' + status.used.provider + '/' + status.used.model) : ('最近调用失败：' + (status.error || '未知错误')),
        status.fallback ? h('span', { className: 'mc-badge' }, '已回退') : null
      ) : null;
      return h('div', { className: 'dsh-model-card' },
        h('style', null, CSS),
        h('div', { className: 'mc-title' }, '路由模型'),
        h('div', { className: 'mc-desc' }, '路由判断和关键词生成共用这个模型；列表来自 DSH 本地配置，保存后立即生效。'),
        state.loading ? h('div', { className: 'mc-status' }, '读取中…') : controls,
        state.error ? h('div', { className: 'mc-error' }, '错误：' + state.error) : null,
        statusEl
      );
    }
    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: PLUGIN_ID,
        inject: () => ({}),
      }, ModelCard)), PLUGIN_ID + ': model config');
    }
    exports.apply = apply;
    exports.inject = ['slots'];
    return module.exports;
  }
});
