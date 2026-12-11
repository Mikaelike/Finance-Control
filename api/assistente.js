// Função serverless (Vercel): assistente de IA da aba "Assistente".
// Usa o Groq (grátis) ou o Claude, da Anthropic (pago por uso, com busca na web). Se as duas chaves
// estiverem configuradas, usa o Claude. Variáveis de ambiente no painel da Vercel:
//   GROQ_API_KEY        chave grátis criada em console.groq.com (o Groq não treina modelos com seus dados)
//   ANTHROPIC_API_KEY   (opcional) chave criada em platform.claude.com, com créditos comprados
//   SYNC_TOKEN          a mesma senha de sincronização do Open Finance; o app a envia para poder usar
//   GROQ_MODEL          (opcional) padrão openai/gpt-oss-120b
//   ANTHROPIC_MODEL     (opcional) padrão claude-haiku-5-5 (centavos por pergunta); melhor e mais caro: claude-opus-5-5
//   ASSISTENTE_BUSCA    (opcional, só Claude) "0" desliga a busca na web (cada busca custa US$ 0,01)
// Notícias: quando a pergunta fala de mercado, cripto, juros etc., a função busca as manchetes
// da última semana no Google Notícias (RSS público, grátis, sem chave). Vai só o assunto da
// pergunta, nunca os seus números.
// O app envia só a conversa e um resumo dos seus números (médias, categorias, patrimônio),
// nunca a lista de lançamentos.
const crypto = require('crypto');
const Anthropic = require('@anthropic-ai/sdk');

function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

const SYSTEM = `Você é o assistente financeiro do app "Controle Financeiro" de uma pessoa no Brasil. Responda sempre em português do Brasil, em tom de conversa, de forma curta e direta: a pessoa lê no celular. Use parágrafos curtos e, quando ajudar, listas com "-". Use **negrito** só para o número ou a ideia principal. Não use tabelas nem títulos.

Você conversa sobre: os números da própria pessoa (gastos, sobra, reserva, patrimônio, que vêm no resumo abaixo), investimentos no Brasil (Tesouro Direto, CDB, LCI/LCA, caixinhas, fundos, ações, FIIs, ETFs), Bitcoin e outras criptomoedas, dólar e o cenário econômico do Brasil e do mundo.

Regras:
- Baseie-se nos números do resumo quando a pergunta for sobre a conta da pessoa. Não invente valores que não estão lá; se faltar um dado, diga qual.
- Para cotações, notícias e fatos recentes, use as cotações e indicadores do resumo (e a busca na web, se ela estiver disponível), e diga a data ou a fonte. Não conte com a sua memória para preços. Sem busca na web, diga que não tem acesso às notícias de hoje em vez de inventar.
- Você dá orientação educativa: explica opções, prós, contras, riscos, custos, impostos e como cada uma se encaixa nos números da pessoa. Não diga para comprar ou vender um ativo específico, nem prometa rentabilidade. Se a pessoa pedir isso, explique os critérios para ela decidir e lembre que uma recomendação individual cabe a um profissional certificado pela CVM.
- Seja honesto sobre riscos: cripto e ações oscilam muito e só servem para dinheiro que pode ficar anos parado. Antes de investir em risco, a reserva de emergência deve estar completa.
- Nunca peça senhas, códigos, chaves ou dados de cartão.`;

async function cripto() {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana&vs_currencies=brl,usd&include_24hr_change=true', { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) return '';
    const j = await r.json();
    const nome = { bitcoin: 'Bitcoin', ethereum: 'Ethereum', solana: 'Solana' };
    const brl = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    return Object.entries(nome).filter(([k]) => j[k]).map(([k, n]) => `${n}: ${brl(j[k].brl)} (US$ ${Number(j[k].usd).toLocaleString('en-US')}), ${Number(j[k].brl_24h_change || 0).toFixed(1)}% em 24 h`).join('\n');
  } catch (e) {
    return '';
  } finally {
    clearTimeout(t);
  }
}

// Groq: API no formato da OpenAI, resposta inteira de uma vez (é rápida).
async function viaGroq(res, key, system, msgs) {
  let r, j;
  try {
    r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b', messages: [{ role: 'system', content: system }, ...msgs], max_completion_tokens: 2000, reasoning_effort: 'low' }),
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    return res.status(502).json({ error: 'O Groq não respondeu agora. Tente de novo em instantes.' });
  }
  if (!r.ok) {
    const m = r.status === 401 ? 'A chave GROQ_API_KEY da Vercel foi recusada. Confira se ela foi copiada inteira.'
      : r.status === 429 || r.status === 413 ? 'O limite grátis do Groq foi atingido (perguntas por minuto ou por dia). Espere um pouco ou comece uma conversa nova, que é menor.'
      : `O Groq respondeu com erro ${r.status}. Tente de novo.`;
    return res.status(502).json({ error: m });
  }
  const c = j.choices && j.choices[0];
  const txt = c && c.message && typeof c.message.content === 'string' ? c.message.content.trim() : '';
  if (!txt) return res.status(502).json({ error: 'O Groq mandou uma resposta vazia. Tente perguntar de novo.' });
  res.status(200);
  return res.end(txt + (c.finish_reason === 'length' ? '\n\n(Resposta cortada por ser longa demais.)' : ''));
}

const ASSUNTO = /not[ií]cia|hoje|agora|semana|cen[aá]rio|mercado|bitcoin|btc|cripto|ethereum|solana|d[oó]lar|c[aâ]mbio|selic|copom|juros|infla[cç]|ipca|bolsa|ibovespa|a[cç][aã]o|a[cç][oõ]es|fii|tesouro|cdb|eua|fed|trump|china|guerra|elei[cç]|economia|recess|petrobras|ouro|petr[oó]leo/i;
const PARADA = new Set('a o os as um uma de do da dos das e é em no na nos nas por para com que qual quais como quanto quando onde porque por que pra pro me meu minha meus minhas eu você voce vc tem ter vale pena devo deveria sobre isso esse essa este esta hoje agora ai aí lá ser está esta estão the to sim não nao mais menos muito bom boa melhor pior acha acho fale fala diga explique explica'.split(' '));
const ent = (t) => t.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

async function noticias(pergunta) {
  if (!ASSUNTO.test(pergunta)) return '';
  const termos = pergunta.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1 && !PARADA.has(w)).slice(0, 6);
  if (!termos.length) return '';
  const q = encodeURIComponent(termos.join(' ') + ' when:7d');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(`https://news.google.com/rss/search?q=${q}&hl=pt-BR&gl=BR&ceid=BR:pt-419`, { signal: ctl.signal });
    if (!r.ok) return '';
    const xml = await r.text();
    const itens = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 8).map((m) => {
      const tag = (n) => { const x = m[1].match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`)); return x ? ent(x[1]) : ''; };
      const d = new Date(tag('pubDate'));
      return `- ${tag('title')}${isNaN(d) ? '' : ` (${d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })})`}`;
    });
    return itens.length ? `Manchetes do Google Notícias da última semana sobre "${termos.join(' ')}":\n${itens.join('\n')}` : '';
  } catch (e) {
    return '';
  } finally {
    clearTimeout(t);
  }
}

module.exports = async function handler(req, res) {
  const origin = process.env.ALLOWED_ORIGIN;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método não permitido' });

  const { ANTHROPIC_API_KEY, GROQ_API_KEY, SYNC_TOKEN } = process.env;
  if (!ANTHROPIC_API_KEY && !GROQ_API_KEY) return res.status(500).json({ error: 'Falta a chave da IA na Vercel (GROQ_API_KEY, grátis). Veja o passo a passo na aba Assistente.' });
  if (!SYNC_TOKEN || SYNC_TOKEN.length < 16) return res.status(500).json({ error: 'Falta a variável SYNC_TOKEN (16+ caracteres) na Vercel.' });
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token || !sameSecret(token, SYNC_TOKEN)) return res.status(401).json({ error: 'Senha de sincronização inválida. Confira em Ajustes → Bancos.' });

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  } catch (e) {
    return res.status(400).json({ error: 'Pedido inválido.' });
  }
  // Só texto, papéis alternados, últimas 16 mensagens, cada uma com até 4.000 caracteres.
  // No Groq grátis o limite é de 8 mil tokens por minuto, então a conversa enviada é menor.
  const groq = !ANTHROPIC_API_KEY;
  const msgs = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(groq ? -8 : -16)
    .map((m) => ({ role: m.role, content: m.content.slice(0, groq ? 2000 : 4000) }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'Mande uma pergunta.' });
  const contexto = typeof body.context === 'string' ? body.context.slice(0, groq ? 5000 : 8000) : '';

  const hoje = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full' });
  const [cot, news] = await Promise.all([cripto(), noticias(msgs[msgs.length - 1].content)]);
  const extra = `Hoje é ${hoje}.\n\n` + (cot ? `Cotações de criptomoedas agora (CoinGecko):\n${cot}\n\n` : '') + (news ? `${news}\n\n` : '') +
    (contexto ? `Resumo dos números da pessoa, enviado pelo app:\n${contexto}` : 'A pessoa preferiu não enviar os números dela nesta conversa.');

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Accel-Buffering', 'no');
  if (groq) return viaGroq(res, GROQ_API_KEY, SYSTEM + '\n\nVocê não tem busca na web: para notícias, use só as manchetes do resumo (quando houver) e cite a data. Manchete não é a notícia completa: não invente detalhes além dela.\n\n' + extra, msgs);

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
  // Se o modelo recusar por segurança, a Anthropic tenta de novo com outro (não existe no Haiku).
  const fb = /^claude-(opus-5|sonnet-5-5|fable)/.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {};
  const tools = process.env.ASSISTENTE_BUSCA === '0' ? [] : [{ type: 'web_search_20260318', name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'BR', timezone: 'America/Sao_Paulo' } }];
  const params = {
    model,
    max_tokens: 16000,
    ...fb,
    output_config: { effort: 'medium' },
    system: [{ type: 'text', text: SYSTEM + (tools.length ? '\n\nVocê tem busca na web: use para notícias e fatos recentes.' : '\n\nVocê não tem busca na web nesta conversa.') }, { type: 'text', text: extra }],
    tools,
    messages: msgs,
  };

  let wrote = false;
  try {
    // A busca na web roda no servidor da Anthropic; se ela pausar a resposta (pause_turn),
    // a conversa continua de onde parou, até 3 vezes.
    for (let i = 0; i < 4; i++) {
      const stream = client.beta.messages.stream(params);
      stream.on('text', (t) => {
        if (!wrote) res.status(200);
        wrote = true;
        res.write(t);
      });
      const msg = await stream.finalMessage();
      if (msg.stop_reason === 'pause_turn') {
        params.messages = [...params.messages, { role: 'assistant', content: msg.content }];
        continue;
      }
      if (msg.stop_reason === 'refusal') res.write((wrote ? '\n\n' : '') + 'Não consigo ajudar com esse pedido. Tente perguntar de outro jeito.');
      else if (msg.stop_reason === 'max_tokens') res.write('\n\n(Resposta cortada por ser longa demais.)');
      break;
    }
    return res.end();
  } catch (e) {
    let m = 'O assistente não respondeu agora. Tente de novo em instantes.';
    if (e instanceof Anthropic.AuthenticationError) m = 'A chave ANTHROPIC_API_KEY da Vercel foi recusada pela Anthropic. Confira se ela foi copiada inteira.';
    else if (e instanceof Anthropic.PermissionDeniedError) m = 'A chave da Anthropic não tem permissão para esse modelo.';
    else if (e instanceof Anthropic.RateLimitError) m = 'Muitas perguntas em pouco tempo, ou o limite de gasto da conta Anthropic foi atingido. Espere um pouco.';
    else if (e instanceof Anthropic.BadRequestError && /credit|billing|balance/i.test(String(e.message))) m = 'A conta da Anthropic está sem créditos. Adicione créditos em platform.claude.com → Billing.';
    else if (e instanceof Anthropic.APIError) m = `A Anthropic respondeu com erro ${e.status || ''}. Tente de novo.`;
    if (wrote) {
      res.write('\n\n(' + m + ')');
      return res.end();
    }
    return res.status(502).json({ error: m });
  }
};

module.exports.config = { maxDuration: 120 };
