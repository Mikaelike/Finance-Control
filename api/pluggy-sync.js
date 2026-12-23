// Função serverless (Vercel) que busca suas transações no Open Finance via Pluggy / Meu Pluggy.
// As chaves NUNCA ficam no código: configure as variáveis de ambiente no painel da Vercel.
//   PLUGGY_CLIENT_ID      client_id do app de desenvolvimento no dashboard.pluggy.ai
//   PLUGGY_CLIENT_SECRET  client_secret do mesmo app
//   PLUGGY_ITEM_IDS       (opcional) ids das conexões (items), separados por vírgula. Os bancos
//                         conectados pelo botão "+ Conectar banco" do app não precisam estar aqui.
//   SYNC_TOKEN            senha longa e aleatória que o app envia para poder sincronizar
//   ALLOWED_ORIGIN        (opcional) endereço do app se ele estiver hospedado em outro domínio,
//                         ex.: https://seuusuario.github.io
const crypto = require('crypto');

const API = 'https://api.pluggy.ai';

// Dia do mês de uma data ISO ("2026-03-10T00:00:00Z" -> 10), sem converter fuso.
function dayOf(x) {
  const m = String(x || '').match(/^\d{4}-\d{2}-(\d{2})/);
  return m ? +m[1] : 0;
}

// Parcela da compra no cartão ("3 de 10"), quando o banco informa.
function instOf(md) {
  const n = Number(md && md.installmentNumber), of = Number(md && md.totalInstallments);
  return of > 1 && n >= 1 && n <= of ? { inst: { n, of } } : {};
}

// Alguns bancos mandam todas as parcelas com a data da compra. Nesse caso a parcela n cai n-1 meses
// depois; sem isso, a compra inteira ficaria somada em um mês só.
function dateOf(t) {
  const date = String(t.date).slice(0, 10), md = t.creditCardMetadata || {}, { inst } = instOf(md);
  if (!inst || inst.n < 2 || String(md.purchaseDate || '').slice(0, 10) !== date) return { date };
  const [y, m, d] = date.split('-').map(Number), k = m - 1 + inst.n - 1;
  const last = new Date(Date.UTC(y, k + 1, 0)).getUTCDate();
  return { date: new Date(Date.UTC(y, k, Math.min(d, last))).toISOString().slice(0, 10), bought: date };
}

function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (v) => String(v || '').split(',').map((s) => s.trim()).filter((s) => UUID.test(s));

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
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const action = String(req.query.action || 'sync');
  if (!((action === 'sync' && req.method === 'GET') || (action === 'connect-token' && req.method === 'POST'))) {
    return res.status(405).json({ error: 'Método não permitido' });
  }

  const { PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET, PLUGGY_ITEM_IDS, SYNC_TOKEN } = process.env;
  if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET || !SYNC_TOKEN || SYNC_TOKEN.length < 16) {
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

    // Token de uso único para abrir a janela oficial da Pluggy (Pluggy Connect) dentro do app.
    // Com itemId, a janela reconecta um banco que pediu nova autorização.
    if (action === 'connect-token') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const appUrl = origin || (host ? `https://${host}/` : undefined);
      const payload = { options: { clientUserId: 'controle-financeiro', avoidDuplicates: true, ...(appUrl ? { oauthRedirectUri: appUrl } : {}) } };
      if (body.itemId && UUID.test(body.itemId)) payload.itemId = body.itemId;
      const { accessToken } = await pluggy('/connect_token', apiKey, { method: 'POST', body: JSON.stringify(payload) });
      return res.status(200).json({ accessToken });
    }

    const itemIds = [...new Set([...ids(PLUGGY_ITEM_IDS), ...ids(req.query.items)])];
    if (!itemIds.length) return res.status(400).json({ error: 'Nenhum banco conectado. Use "+ Conectar banco" no app.' });
    const out = [];
    const accounts = [];
    const items = [];
    const investments = [];
    const refreshing = [];
    for (const itemId of itemIds) {
      // Um banco com problema não impede os outros de sincronizar.
      try {
        const it = await pluggy(`/items/${itemId}`, apiKey);
        items.push({ id: itemId, name: (it.connector && it.connector.name) || 'Banco', status: it.status || '', executionStatus: it.executionStatus || '', updatedAt: it.lastUpdatedAt || it.updatedAt || null });
        // refresh=1: pede à Pluggy para buscar dados novos no banco agora (o resultado chega em
        // alguns minutos; a próxima sincronização traz). Só se a última atualização tem mais de
        // 1 hora e o banco não espera nada do usuário, para não abusar da API.
        if (req.query.refresh === '1') {
          const last = Date.parse(it.lastUpdatedAt || it.updatedAt || 0) || 0;
          const busy = /UPDATING|CREATING|LOGIN_IN_PROGRESS|WAITING_USER_INPUT|LOGIN_ERROR/.test(`${it.status} ${it.executionStatus}`);
          if (!busy && Date.now() - last > 60 * 60 * 1000) {
            try { await pluggy(`/items/${itemId}`, apiKey, { method: 'PATCH', body: '{}' }); refreshing.push(itemId); } catch (e) { /* segue com o que já existe */ }
          }
        }
      } catch (e) {
        items.push({ id: itemId, name: 'Banco', status: 'NOT_FOUND', error: e.message });
        continue;
      }
      try {
        const acc = await pluggy(`/accounts?itemId=${encodeURIComponent(itemId)}`, apiKey);
        for (const a of acc.results || []) {
          // Cartão: dia de fechamento e de vencimento da fatura atual, quando o banco informa.
          const cd = a.type === 'CREDIT' && a.creditData ? a.creditData : null;
          // Faturas fechadas, uma por mês. No Open Finance o saldo do cartão é o limite usado (soma
          // todas as faturas e parcelas futuras), então é daqui que sai o valor de cada mês.
          let bills = [];
          if (a.type === 'CREDIT') {
            try {
              const b = await pluggy(`/bills?accountId=${encodeURIComponent(a.id)}`, apiKey);
              bills = (b.results || []).filter((x) => x.id && /^\d{4}-\d{2}-\d{2}/.test(String(x.dueDate)))
                .map((x) => ({ id: x.id, due: String(x.dueDate).slice(0, 10), total: Number(x.totalAmount) || 0 }))
                .sort((x, y) => x.due.localeCompare(y.due)).slice(-24);
            } catch (e) { /* o banco não informa faturas: o app separa pelo dia de fechamento */ }
          }
          accounts.push({ id: a.id, itemId, name: a.marketingName || a.name, type: a.type, subtype: a.subtype || '', balance: Number(a.balance) || 0,
            ...(cd ? { closeDay: dayOf(cd.balanceCloseDate), dueDay: dayOf(cd.balanceDueDate) } : {}), ...(bills.length ? { bills } : {}) });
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
                ...dateOf(t),
                description: t.description || t.descriptionRaw || '',
                amount: Math.abs(amt),
                flow,
                category: t.category || '',
                status: t.status || '',
                accountType: a.type, // BANK ou CREDIT (cartão)
                accountName: a.name,
                accountId: a.id,
                ...instOf(t.creditCardMetadata),
                ...(t.creditCardMetadata && t.creditCardMetadata.billId ? { billId: t.creditCardMetadata.billId } : {}),
              });
            }
            qs = page.next || null;
          }
        }
      } catch (e) {
        const it = items[items.length - 1];
        it.error = e.message;
      }
      // Saldos atuais dos investimentos (caixinha, CDB, Tesouro, ações). Se o banco não
      // compartilhar investimentos, a lista só fica vazia.
      try {
        for (let page = 1, total = 1; page <= total && page <= 20; page++) {
          const inv = await pluggy(`/investments?itemId=${encodeURIComponent(itemId)}&pageSize=200&page=${page}`, apiKey);
          total = inv.totalPages || 1;
          for (const v of inv.results || []) {
            if (v.status === 'TOTAL_WITHDRAWAL') continue;
            investments.push({ itemId, name: v.name || '', type: v.type || '', subtype: v.subtype || '', balance: Number(v.balance) || 0 });
          }
        }
      } catch (e) { /* investimentos indisponíveis para esta conexão */ }
      const it = items[items.length - 1];
      const names = [...new Set(accounts.filter((a) => a.itemId === itemId).map((a) => a.name).filter(Boolean))];
      if (names.length) it.accounts = names;
    }
    return res.status(200).json({ items, accounts, investments, transactions: out, refreshing });
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Falha ao falar com a Pluggy.' });
  }
};
