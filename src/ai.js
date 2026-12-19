// ai.js — the AI wrapper. Turns an opportunity description + anchors into a sourced deal config by asking Reem
// (the Reem organization API, POST /v1/org/messages) with the pricing instructions and a JSON Schema for the answer.
// Each Raed project has its own Reem organization key, so Reem meters and bills this app's usage on its own line.
// The key comes from the platform env (REEM_API_KEY, rk_org_...) or an in-app /settings override.

import { SYSTEM_PROMPT, DEAL_SCHEMA } from './knowledge.js';

const BASE = (process.env.REEM_API_BASE || 'https://api.reem.chat').replace(/\/+$/, '');
// Reem's answers for this task can take a few minutes (it reasons over the whole intake form).
const TIMEOUT_MS = 10 * 60 * 1000;

let runtimeKey = null; // in-memory override set via /settings; resets on restart

export function setApiKey(k) { runtimeKey = (k && k.trim()) || null; }
export function resolveKey() { return runtimeKey || process.env.REEM_API_KEY || null; }
export function hasApiKey() { return Boolean(resolveKey()); }
export function keySource() {
  if (runtimeKey) return 'in-app override';
  if (process.env.REEM_API_KEY) return 'platform environment (REEM_API_KEY)';
  return 'none — set one in Settings or via the platform';
}

/** One request to Reem. Throws with Reem's own message on any refusal or failed run. */
export async function askReem(body, { fetchImpl = fetch, key = resolveKey() } = {}) {
  if (!key) throw new Error('No Reem API key available. The platform normally injects REEM_API_KEY; otherwise add one in Settings.');
  if (!/^rk_org_/.test(key)) throw new Error('The Reem key must be an organization key (rk_org_...).');
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetchImpl(`${BASE}/v1/org/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
  } catch (e) {
    throw new Error(ac.signal.aborted ? 'Reem took too long to answer. Try again.' : 'Could not reach Reem: ' + e.message);
  } finally {
    clearTimeout(t);
  }
  let j = null;
  try { j = await res.json(); } catch { j = null; }
  if (!res.ok) throw new Error((j && j.error && j.error.message) || `Reem answered ${res.status}.`);
  if (!j || j.status !== 'completed') throw new Error((j && j.error && j.error.message) || 'Reem did not finish the request.');
  return j;
}

function userMessage(input) {
  // input is the parsed intake form (anchors + optional fields + free-text notes)
  const lines = [];
  if (input.freeText && input.freeText.trim()) {
    lines.push('Opportunity description:');
    lines.push(input.freeText.trim());
    lines.push('');
  }
  const field = (label, v) => { if (v !== undefined && v !== null && String(v).trim() !== '') lines.push(`- ${label}: ${v}`); };
  lines.push('Structured anchors provided (blank = infer or flag as assumption):');
  field('Company name', input.name);
  field('Revenue model (how it makes money)', input.revenueModel);
  field('Current revenue / ARR ($M)', input.revenue);
  field('Current YoY growth (%)', input.growthPct);
  field('Asked post-money ($M)', input.askedPost);
  field('Mode', input.mode);
  field('Gross margin (%)', input.gmPct);
  field('Hold (years)', input.hold);
  field('Target MOIC (x)', input.target);
  field('Check size ($M)', input.checkSize);
  field('Entry ownership (%)', input.ownershipPct);
  field('Future dilution (%)', input.dilutionPct);
  field('Notes (waterfall / NRR / moat / TAM / three-box, anything else)', input.notes);
  lines.push('');
  lines.push('Classify the rock, pull the sourced tier multiples, assemble the deal config, and flag every assumption.');
  return lines.join('\n');
}

export async function buildDealConfig(input, opts = {}) {
  const r = await askReem({
    instructions: SYSTEM_PROMPT,
    input: userMessage(input),
    temperature: 0,
    response_format: { type: 'json_schema', json_schema: { name: 'deal_config', schema: DEAL_SCHEMA } },
  }, opts);
  if (r.error) throw new Error(r.error.message || 'Reem could not price this opportunity.');
  const parsed = r.json;
  if (!parsed || typeof parsed !== 'object') throw new Error('Reem did not return a deal config.');
  return {
    rationale: parsed.rationale || '',
    assumptions: Array.isArray(parsed.assumptions) ? parsed.assumptions : [],
    deal: parsed.deal || {},
    usage: r.usage || null,
  };
}
