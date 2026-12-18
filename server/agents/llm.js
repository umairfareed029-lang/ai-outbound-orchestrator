'use strict';
// Provider-neutral LLM client. Supports OpenAI, any OpenAI-compatible server (for example a local
// Ollama at http://localhost:11434/v1) and Anthropic. When no live LLM is configured the agents use
// the built-in rule engines instead, so the system always works without an API key.
const fs = require('fs');
const path = require('path');
const providers = require('../services/providers');
const { request } = require('../connectors/http');

const PROMPT_DIR = path.join(__dirname, 'prompts');
const promptCache = {};
function prompt(name) {
  if (!promptCache[name]) promptCache[name] = fs.readFileSync(path.join(PROMPT_DIR, `${name}.txt`), 'utf8');
  return promptCache[name];
}
const fill = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? '' : String(vars[k])));

async function settingsFor() {
  const p = await providers.get('llm');
  if (p.mode !== 'live') return null;
  return { kind: p.config.kind || 'openai', baseUrl: (p.config.baseUrl || '').replace(/\/$/, ''), model: p.config.model, apiKey: p.secret };
}

async function enabled() {
  return Boolean(await settingsFor());
}

// Extracts the first JSON object from a model response (models sometimes wrap JSON in code fences).
function parseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* fall through */ }
  }
  return null;
}

async function chat({ system, user, temperature = 0.2, maxTokens = 1200, cfg }) {
  const c = cfg || (await settingsFor());
  if (!c) throw new Error('No live LLM configured');
  if (c.kind === 'anthropic') {
    const data = await request('llm', `${c.baseUrl || 'https://api.anthropic.com/v1'}/messages`, {
      method: 'POST',
      headers: { 'x-api-key': c.apiKey, 'anthropic-version': '2023-06-01' },
      body: { model: c.model, max_tokens: maxTokens, temperature, system, messages: [{ role: 'user', content: user }] },
      timeoutMs: 90000,
    });
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { text, model: data.model || c.model };
  }
  const headers = c.apiKey ? { Authorization: `Bearer ${c.apiKey}` } : {};
  const body = { model: c.model, temperature, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' } };
  let data;
  try {
    data = await request('llm', `${c.baseUrl || 'https://api.openai.com/v1'}/chat/completions`, { method: 'POST', headers, body, timeoutMs: 90000 });
  } catch (e) {
    if (e.status !== 400) throw e;
    delete body.response_format; // some OpenAI-compatible servers do not support JSON mode
    data = await request('llm', `${c.baseUrl || 'https://api.openai.com/v1'}/chat/completions`, { method: 'POST', headers, body, timeoutMs: 90000 });
  }
  const text = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : '';
  return { text, model: data.model || c.model };
}

// Calls the model and returns parsed JSON. Retries once with the validation error as feedback.
async function json({ system, user, validate, temperature }) {
  const attempts = [];
  let feedback = '';
  for (let i = 0; i < 2; i++) {
    const res = await chat({ system, user: feedback ? `${user}\n\nYour previous answer was rejected: ${feedback}\nReturn corrected JSON only.` : user, temperature });
    const parsed = parseJson(res.text);
    const problem = parsed ? validate(parsed) : 'the answer was not valid JSON';
    attempts.push({ raw: res.text, model: res.model, problem });
    if (!problem) return { data: parsed, model: res.model, raw: res.text, attempts };
    feedback = problem;
  }
  const err = new Error(`LLM output rejected: ${attempts[attempts.length - 1].problem}`);
  err.attempts = attempts;
  throw err;
}

module.exports = { prompt, fill, chat, json, enabled, parseJson, settingsFor };
