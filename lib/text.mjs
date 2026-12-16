const GREETING_RE = /^(你好|您好|嗨|哈喽|哈喽呀|在吗|在不在|嗯+|哦+|好的|好|谢谢|多谢|ok|okay|thanks|thank you|hi|hello|hey|早|早上好|晚上好|晚安)[啊呀呢吧哦喔~～!！。.,，?？\s]*$/i;

/** 判断消息是否为纯问候/短寒暄（用于跳过路由模型调用）。 */
export function isGreeting(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (t.length > 24) return false;
  return GREETING_RE.test(t);
}

/** 只认真实用户输入（source.kind === 'user'），过滤插件/system-reminder 注入。 */
export function isRealUserMessage(m) {
  return Boolean(m && m.role === 'user' && m.source && m.source.kind === 'user');
}

/** 拼接所有真实用户消息的文本内容，供路由判断使用。 */
export function extractTextFromUserMessages(messages) {
  const userMsgs = (messages || []).filter(isRealUserMessage);
  return userMsgs.map(m => (m.content || []).map(b => (b && b.type === 'text' && typeof b.text === 'string') ? b.text : '').join('')).join('\n').trim();
}

/** 取最后一条真实用户消息的 id，用于同一消息去重。 */
export function lastUserMessageId(messages) {
  const userMsgs = (messages || []).filter(isRealUserMessage);
  const last = userMsgs[userMsgs.length - 1];
  return last ? (last.id || null) : null;
}
