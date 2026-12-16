// Função serverless (Vercel): assistente de IA da aba "Assistente".
// Usa o Groq (grátis) ou o Claude, da Anthropic (pago por uso, com busca na web). Se as duas chaves
// estiverem configuradas, usa o Claude. Variáveis de ambiente no painel da Vercel:
//   GROQ_API_KEY        chave grátis criada em console.groq.com (o Groq não treina modelos com seus dados)
//   ANTHROPIC_API_KEY   (opcional) chave criada em platform.claude.com, com créditos comprados
//   SYNC_TOKEN          a mesma senha de sincronização do Open Finance; o app a envia para poder usar
//   GROQ_MODEL          (opcional) padrão openai/gpt-oss-120b
//   GROQ_FALLBACK_MODEL (opcional) modelo reserva quando o principal dá limite (429) ou erro; padrão llama-3.1-8b-instant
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
// Devolve { ok, status, txt, finish } e nunca lança erro: quem chama decide se tenta o modelo reserva.
async function groqCall(key, model, system, msgs, maxTok) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      // reasoning_effort só existe nos modelos gpt-oss; os outros recusam o campo.
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...msgs], max_completion_tokens: maxTok, ...(/gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}) }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: r.status };
    const c = j.choices && j.choices[0];
    const txt = c && c.message && typeof c.message.content === 'string' ? c.message.content.trim() : '';
    if (!txt) return { ok: false, status: 'vazio' };
    return { ok: true, status: 200, txt, finish: c.finish_reason, usage: j.usage };
  } catch (e) {
    return { ok: false, status: e && e.name === 'AbortError' ? 'tempo' : 'rede' };
  } finally {
    clearTimeout(t);
  }
}

// Erros em que vale tentar o modelo reserva: limite (429/413), servidor fora (5xx), tempo esgotado ou rede.
const retryable = (s) => s === 429 || s === 413 || s === 'tempo' || s === 'rede' || s === 'vazio' || (typeof s === 'number' && s >= 500);

const groqMsg = (s) => s === 401 ? 'A chave GROQ_API_KEY da Vercel foi recusada. Confira se ela foi copiada inteira.'
  : s === 429 || s === 413 ? 'o limite grátis do Groq foi atingido (perguntas por minuto ou por dia)'
  : s === 'tempo' ? 'o Groq demorou demais para responder'
  : s === 'vazio' ? 'o Groq mandou uma resposta vazia'
  : s === 'rede' ? 'o Groq não respondeu'
  : `o Groq respondeu com erro ${s}`;

// ---- Orçamento de contexto ----
// Blocos que o app pode mandar (cada pergunta leva só os que precisa), em ordem de prioridade, com o teto de caracteres de cada um.
const BLOCOS = { resumo: 'Resumo do mês', categorias: 'Categorias e orçamento', anomalias: 'Desvios do mês', patrimonio: 'Patrimônio e investimentos', indicadores: 'Indicadores do Banco Central', fluxo: 'Fluxo previsto e metas' };
const TETO = { groq: { bloco: 900, total: 2800, hist: 5000 }, claude: { bloco: 2000, total: 8000, hist: 40000 } };
const est = (s) => Math.ceil(String(s || '').length / 4); // estimativa grosseira: ~4 caracteres por token

function montaContexto(body, lim) {
  const usados = [];
  let out = '';
  if (body.blocks && typeof body.blocks === 'object' && !Array.isArray(body.blocks)) {
    for (const k of Object.keys(BLOCOS)) {
      const v = body.blocks[k];
      if (typeof v !== 'string' || !v.trim()) continue;
      const parte = `[${BLOCOS[k]}]\n${v.trim().slice(0, lim.bloco)}`;
      if (out.length + parte.length + 2 > lim.total) break;
      out += (out ? '\n\n' : '') + parte;
      usados.push(k);
    }
  } else if (typeof body.context === 'string' && body.context.trim()) {
    out = body.context.slice(0, lim.total); // app antigo: texto único
    usados.push('texto');
  }
  return { texto: out, usados };
}

// Compacta a conversa: as 4 últimas mensagens vão inteiras (até o teto de cada uma), as anteriores encurtadas,
// e as mais antigas saem até caber no orçamento. A conversa sempre começa por uma pergunta.
function compacta(msgs, total, cada) {
  const n = msgs.length;
  let m = msgs.map((x, i) => {
    const recente = i >= n - 4;
    const max = recente ? cada : x.role === 'assistant' ? 400 : 600;
    return { role: x.role, content: x.content.length > max ? x.content.slice(0, max) + '…' : x.content };
  });
  const tam = () => m.reduce((a, x) => a + x.content.length, 0);
  while (m.length > 1 && tam() > total) m.shift();
  while (m.length && m[0].role !== 'user') m.shift();
  return m;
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
    res.setHeader('Access-Control-Expose-Headers', 'X-Assistente-Provedor, X-Assistente-Reserva');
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
  const t0 = Date.now();
  const modo = body.mode === 'det' ? 'det' : 'curta';
  // Log estruturado para a Vercel: só números e nomes de provedor/modelo, nunca o texto da conversa ou do resumo.
  const log = { ev: 'assistente', modo, tentativas: [], reserva: false };
  const fim = (extra) => { try { console.log(JSON.stringify({ ...log, ...extra, ms: Date.now() - t0 })); } catch (e) { /* sem log */ } };

  // Só texto, papéis alternados. No Groq grátis o limite é de poucos mil tokens por minuto, então tudo vai menor.
  const groqPrincipal = !ANTHROPIC_API_KEY;
  const lim = TETO[groqPrincipal ? 'groq' : 'claude'];
  const brutas = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-16);
  const msgsClaude = compacta(brutas, TETO.claude.hist, 4000);
  const msgsGroq = compacta(brutas, TETO.groq.hist, 2000);
  const msgs = groqPrincipal ? msgsGroq : msgsClaude;
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return res.status(400).json({ error: 'Mande uma pergunta.' });
  const ctxClaude = montaContexto(body, TETO.claude);
  const ctxGroq = montaContexto(body, TETO.groq);
  log.blocos = (groqPrincipal ? ctxGroq : ctxClaude).usados;

  const hoje = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full' });
  const [cot, news] = await Promise.all([cripto(), noticias(msgs[msgs.length - 1].content)]);
  const extra = (ctx, curto) => `Hoje é ${hoje}.\n\n` + (cot ? `Cotações de criptomoedas agora (CoinGecko):\n${cot}\n\n` : '') +
    (news ? `${curto ? news.split('\n').slice(0, 5).join('\n') : news}\n\n` : '') +
    (ctx.texto ? `Resumo dos números da pessoa, enviado pelo app (só as partes ligadas à pergunta):\n${ctx.texto}` : 'A pessoa preferiu não enviar os números dela nesta conversa.');
  const estilo = modo === 'det'
    ? '\n\nModo detalhado: pode explicar com mais profundidade, em até umas 400 palavras, com exemplos e números do resumo.'
    : '\n\nModo curto: responda em até umas 120 palavras, direto ao ponto. Se a pessoa quiser mais, ela pede.';

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Accel-Buffering', 'no');

  // Tenta os modelos do Groq em ordem (principal e reserva). Responde e devolve true quando um deles funciona.
  const groqSys = SYSTEM + estilo + '\n\nVocê não tem busca na web: para notícias, use só as manchetes do resumo (quando houver) e cite a data. Manchete não é a notícia completa: não invente detalhes além dela.\n\n' + extra(ctxGroq, true);
  const groqModelos = [process.env.GROQ_MODEL || 'openai/gpt-oss-120b', process.env.GROQ_FALLBACK_MODEL || 'llama-3.1-8b-instant'].filter((x, i, a) => a.indexOf(x) === i);
  let ultimoGroq = null;
  let primeiroGroq = null;
  async function tentaGroq(reservaDesde) {
    for (let i = 0; i < groqModelos.length; i++) {
      const model = groqModelos[i];
      const t = Date.now();
      const r = await groqCall(GROQ_API_KEY, model, groqSys, msgsGroq, modo === 'det' ? 1800 : 700);
      log.tentativas.push({ prov: 'groq', model, status: r.status, ms: Date.now() - t });
      ultimoGroq = r.status;
      if (primeiroGroq === null) primeiroGroq = r.status;
      if (r.ok) {
        const reserva = reservaDesde || i > 0;
        log.reserva = reserva;
        res.setHeader('X-Assistente-Provedor', `groq:${model}`);
        if (reserva) res.setHeader('X-Assistente-Reserva', '1');
        res.status(200);
        res.end(r.txt + (r.finish === 'length' ? '\n\n(Resposta cortada por ser longa demais. Peça a versão detalhada se quiser mais.)' : ''));
        fim({ ok: true, prov: 'groq', model, estIn: est(groqSys) + est(msgsGroq.map((m) => m.content).join('')), estOut: r.usage && r.usage.completion_tokens || est(r.txt), outChars: r.txt.length });
        return true;
      }
      if (!retryable(r.status)) break; // chave recusada ou pedido inválido: outro modelo do Groq não resolve
    }
    return false;
  }

  if (groqPrincipal) {
    if (await tentaGroq(false)) return;
    fim({ ok: false, err: String(ultimoGroq) });
    const m = ultimoGroq === 401 ? groqMsg(401)
      : `Não consegui responder agora: ${groqMsg(primeiroGroq)}${groqModelos.length > 1 ? ', e o modelo reserva também não respondeu' : ''}. Espere um minuto ou comece uma conversa nova, que é menor.`;
    return res.status(502).json({ error: m });
  }

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
  const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
  // Se o modelo recusar por segurança, a Anthropic tenta de novo com outro (não existe no Haiku).
  const fb = /^claude-(opus-5|sonnet-5-5|fable)/.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {};
  const tools = process.env.ASSISTENTE_BUSCA === '0' ? [] : [{ type: 'web_search_20260318', name: 'web_search', max_uses: 3, user_location: { type: 'approximate', country: 'BR', timezone: 'America/Sao_Paulo' } }];
  const params = {
    model,
    max_tokens: modo === 'det' ? 16000 : 4000,
    ...fb,
    output_config: { effort: 'medium' },
    system: [{ type: 'text', text: SYSTEM + estilo + (tools.length ? '\n\nVocê tem busca na web: use para notícias e fatos recentes.' : '\n\nVocê não tem busca na web nesta conversa.') }, { type: 'text', text: extra(ctxClaude, false) }],
    tools,
    messages: msgsClaude,
  };

  let wrote = false;
  let outChars = 0;
  const tc = Date.now();
  try {
    // A busca na web roda no servidor da Anthropic; se ela pausar a resposta (pause_turn),
    // a conversa continua de onde parou, até 3 vezes.
    let usage = null;
    for (let i = 0; i < 4; i++) {
      const stream = client.beta.messages.stream(params);
      stream.on('text', (t) => {
        if (!wrote) {
          res.setHeader('X-Assistente-Provedor', `claude:${model}`);
          res.status(200);
        }
        wrote = true;
        outChars += t.length;
        res.write(t);
      });
      const msg = await stream.finalMessage();
      usage = msg.usage || usage;
      if (msg.stop_reason === 'pause_turn') {
        params.messages = [...params.messages, { role: 'assistant', content: msg.content }];
        continue;
      }
      if (msg.stop_reason === 'refusal') res.write((wrote ? '\n\n' : '') + 'Não consigo ajudar com esse pedido. Tente perguntar de outro jeito.');
      else if (msg.stop_reason === 'max_tokens') res.write('\n\n(Resposta cortada por ser longa demais.)');
      break;
    }
    log.tentativas.push({ prov: 'claude', model, status: 200, ms: Date.now() - tc });
    fim({ ok: true, prov: 'claude', model, estIn: usage && usage.input_tokens || null, estOut: usage && usage.output_tokens || Math.ceil(outChars / 4), outChars });
    return res.end();
  } catch (e) {
    const st = e && e.status ? e.status : 'rede';
    log.tentativas.push({ prov: 'claude', model, status: st, ms: Date.now() - tc });
    let m = 'O assistente não respondeu agora. Tente de novo em instantes.';
    if (e instanceof Anthropic.AuthenticationError) m = 'A chave ANTHROPIC_API_KEY da Vercel foi recusada pela Anthropic. Confira se ela foi copiada inteira.';
    else if (e instanceof Anthropic.PermissionDeniedError) m = 'A chave da Anthropic não tem permissão para esse modelo.';
    else if (e instanceof Anthropic.RateLimitError) m = 'Muitas perguntas em pouco tempo, ou o limite de gasto da conta Anthropic foi atingido. Espere um pouco.';
    else if (e instanceof Anthropic.BadRequestError && /credit|billing|balance/i.test(String(e.message))) m = 'A conta da Anthropic está sem créditos. Adicione créditos em platform.claude.com → Billing.';
    else if (e instanceof Anthropic.APIError) m = `A Anthropic respondeu com erro ${e.status || ''}. Tente de novo.`;
    if (wrote) {
      fim({ ok: false, prov: 'claude', model, err: String(st), parcial: true });
      res.write('\n\n(' + m + ')');
      return res.end();
    }
    // Nada foi escrito ainda: com limite, sobrecarga, erro do servidor ou sem créditos, tenta o Groq como reserva.
    const reservaOk = GROQ_API_KEY && (st === 429 || st === 529 || st === 'rede' || (typeof st === 'number' && st >= 500) || /credit|billing|balance/i.test(String(e && e.message)));
    if (reservaOk && (await tentaGroq(true))) return;
    fim({ ok: false, prov: 'claude', model, err: String(st) });
    return res.status(502).json({ error: reservaOk ? `${m} O modelo reserva (Groq) também não respondeu.` : m });
  }
};

module.exports.config = { maxDuration: 120 };
