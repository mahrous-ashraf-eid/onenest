// Round 79: the conversation detail surface (reply suggestion, sales assist,
// offer drafts, local-sales status) renders from HD_I18N in the active
// language - English mode must not leak hardcoded Arabic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../../web/public/app.js', import.meta.url), 'utf8');
const slice = (a, b) => src.slice(src.indexOf(a), src.indexOf(b));
const code = [
  slice('const esc =', 'const api ='),
  slice('const HD_I18N =', 'const hdRoot ='),
  'const hdRoot = { lang: "en" };',
  slice('const dtLocale =', 'function renderDynamic'),
  slice('let convGen', 'async function salesAssist'),
].join('\n');

function boot(messages, quotes, localStatus) {
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) els.set(id, { innerHTML: '', textContent: '',replaceChildren(){this.innerHTML='';this.textContent='';} });
    return els.get(id);
  };
  const api = async (url) => {
    if (url.includes('/messages')) return { status: 200, data: { messages } };
    if (url.includes('/sales-quotes')) return { status: 200, data: { quotes } };
    if (url.includes('/local-sales-status')) return { status: 200, data: localStatus };
    return { status: 404, data: {} };
  };
  const ctx = { $: el, api,renderConvs(){},lastConvRows:[],renderThreadToolbar(){}, openConv: null, tenantId: 't', Date, Number, JSON, Promise, msg: (id, text) => { el(id).textContent = text; } };
  vm.runInNewContext(code + '\nglobalThis.ops = { openConversation };', ctx);
  return { ops: ctx.ops, el };
}

const messages = [{ body: 'عايز 2 من المنتج ده', suggestion: 'رد مقترح' }];
const quotes = [{
  id: 'q1', qty: 2, unitPrice: 100, shipping: 30, total: 230, status: 'open',
  mock: true, source: 'sales-assist-mock', missingFields: ['governorate', 'phone'],
  createdAt: '2026-11-23T00:00:00.000Z',
}];
const localStatus = {
  localFixture: true, sendAuthorized: false,
  operations: [{
    text: 'draft', outboundState: 'prepared', costState: 'held', localFixture: true,
    sendAuthorized: false, uncertain: false, reviewRequired: false, grantRevoked: false,
    grantStopped: false, grantExpired: false, grantChanged: false, catalogChanged: true, newerInquiry: false,
  }],
};

test('conversation surface renders fully in English when lang is en', async () => {
  const { ops, el } = boot(messages, quotes, localStatus);
  await ops.openConversation('c1');
  const msgHtml = el('msgList').innerHTML;
  const html = el('quoteList').innerHTML + el('localSalesStatus').innerHTML;
  assert.match(msgHtml, /Suggest a reply/);
  assert.match(msgHtml, /Sales assistant \(mock\)/);
  // strip stored customer content (verbatim by design) before the EN-only check
  const chrome = msgHtml.replace('عايز 2 من المنتج ده', '').replace('رد مقترح', '') + html;
  assert.match(html, /Offer draft \(mock\): 2 × EGP 100 \+ shipping EGP 30 = <b>EGP 230<\/b>/);
  assert.match(html, /Missing fields \(heuristic detection, not verification\): Governorate, Phone number/);
  assert.match(html, /Draft for display only - not an order/);
  assert.match(html, /Prepared reply status \(local test only\)/);
  assert.match(html, /Reply prepared locally, not sent/);
  assert.match(html, /Price, product or stock changed; a fresh check is required/);
  assert.match(html, /Local only · no send authorization/);
  assert.doesNotMatch(chrome, /[\u0600-\u06FF]/, 'no Arabic UI phrases in EN mode');
});

test('stored customer content stays verbatim regardless of UI language', async () => {
  const { ops, el } = boot(messages, quotes, localStatus);
  await ops.openConversation('c1');
  assert.match(el('msgList').innerHTML, /عايز 2 من المنتج ده/);
});
