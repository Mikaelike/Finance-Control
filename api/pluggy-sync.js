// Função serverless (Vercel) que busca suas transações no Open Finance via Pluggy / Meu Pluggy.
// As chaves NUNCA ficam no código: configure as variáveis de ambiente no painel da Vercel.
//   PLUGGY_CLIENT_ID      client_id do app de desenvolvimento no dashboard.pluggy.ai
//   PLUGGY_CLIENT_SECRET  client_secret do mesmo app
//   PLUGGY_ITEM_IDS       ids das conexões (items), separados por vírgula
//   SYNC_TOKEN            senha longa e aleatória que o app envia para poder sincronizar
//   ALLOWED_ORIGIN        (opcional) endereço do app se ele estiver hospedado em outro domínio,
//                         ex.: https://seuusuario.github.io
const crypto = require('crypto');

const API = 'https://api.pluggy.ai';

function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

async function pluggy(path, apiKey, init = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'X-API-KEY': apiKey } : {}), ...(init.headers || {}) },
  });
  if (!r.ok) throw new Error(`Pluggy ${path.split('?')[0]} respondeu ${r.status}`);
  return r.json();
}

module.exports = async function handler(req, res) {
  const origin = process.env.ALLOWED_ORIGIN;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método não permitido' });

  const { PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET, PLUGGY_ITEM_IDS, SYNC_TOKEN } = process.env;
  if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET || !PLUGGY_ITEM_IDS || !SYNC_TOKEN || SYNC_TOKEN.length < 16) {
    return res.status(500).json({ error: 'Servidor sem configuração: confira as variáveis de ambiente (SYNC_TOKEN precisa de 16+ caracteres).' });
  }
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token || !sameSecret(token, SYNC_TOKEN)) return res.status(401).json({ error: 'Senha de sincronização inválida.' });

  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? req.query.from : `${new Date().getFullYear()}-01-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? req.query.to : undefined;

  try {
    const { apiKey } = await pluggy('/auth', null, {
      method: 'POST',
      body: JSON.stringify({ clientId: PLUGGY_CLIENT_ID, clientSecret: PLUGGY_CLIENT_SECRET }),
    });
    const out = [];
    const accounts = [];
    for (const itemId of PLUGGY_ITEM_IDS.split(',').map((s) => s.trim()).filter(Boolean)) {
      const acc = await pluggy(`/accounts?itemId=${encodeURIComponent(itemId)}`, apiKey);
      for (const a of acc.results || []) {
        accounts.push({ id: a.id, name: a.name, type: a.type, balance: a.balance });
        let qs = `?accountId=${encodeURIComponent(a.id)}&dateFrom=${from}` + (to ? `&dateTo=${to}` : '');
        for (let guard = 0; qs && guard < 50; guard++) {
          const page = await pluggy(`/v2/transactions${qs}`, apiKey);
          for (const t of page.results || []) {
            const amt = Number(t.amount) || 0;
            // Cartão: valor positivo é compra, negativo é pagamento/estorno.
            // Conta: usa o tipo (CREDIT entrou, DEBIT saiu) e, sem ele, o sinal do valor.
            const flow = a.type === 'CREDIT' ? (amt > 0 ? 'out' : 'in')
              : t.type === 'CREDIT' ? 'in' : t.type === 'DEBIT' ? 'out' : amt < 0 ? 'out' : 'in';
            out.push({
              id: t.id,
              date: String(t.date).slice(0, 10),
              description: t.description || t.descriptionRaw || '',
              amount: Math.abs(amt),
              flow,
              category: t.category || '',
              status: t.status || '',
              accountType: a.type, // BANK ou CREDIT (cartão)
              accountName: a.name,
            });
          }
          qs = page.next || null;
        }
      }
    }
    return res.status(200).json({ accounts, transactions: out });
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Falha ao falar com a Pluggy.' });
  }
};
