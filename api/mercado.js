// Função serverless (Vercel) com indicadores públicos do Banco Central para a aba Investir.
// Não usa chave nem senha: são dados abertos. A resposta fica em cache na Vercel por 6 horas,
// então o Banco Central recebe no máximo algumas consultas por dia.
//   O SGS aceita no máximo ultimos/20; acima disso responde 400.
//   Séries SGS: 432 Selic meta, 4389 CDI anual, 13522 IPCA 12 meses, 1 dólar PTAX venda.
//   Focus (expectativas do mercado): Selic e IPCA para este ano e o próximo.
const SGS = { selic: 432, cdi: 4389, ipca12: 13522, dolar: 1 };
const BCB = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs.';
const FOCUS = 'https://olinda.bcb.gov.br/olinda/servico/Expectativas/versao/v1/odata/ExpectativasMercadoAnuais';

const num = (v) => {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function serie(cod, n) {
  const j = await getJson(`${BCB}${cod}/dados/ultimos/${n}?formato=json`);
  return (Array.isArray(j) ? j : []).map((x) => ({ d: x.data, v: num(x.valor) })).filter((x) => x.v != null);
}

async function focus() {
  const ano = new Date().getFullYear();
  const q = new URLSearchParams({
    $top: '60',
    $filter: `(Indicador eq 'Selic' or Indicador eq 'IPCA') and (DataReferencia eq '${ano}' or DataReferencia eq '${ano + 1}')`,
    $orderby: 'Data desc',
    $select: 'Indicador,Data,DataReferencia,Mediana,baseCalculo',
    $format: 'json',
  });
  const j = await getJson(`${FOCUS}?${q.toString().replace(/\+/g, '%20')}`);
  const out = {};
  for (const x of (j && j.value) || []) {
    if (x.baseCalculo != null && x.baseCalculo !== 0) continue;
    const k = `${x.Indicador === 'Selic' ? 'selic' : 'ipca'}${x.DataReferencia}`;
    if (!out[k]) out[k] = { v: num(x.Mediana), d: x.Data };
  }
  return out;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método não permitido' });
  const origin = process.env.ALLOWED_ORIGIN;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  const jobs = Object.entries(SGS).map(([k, cod]) => serie(cod, k === 'dolar' ? 20 : 2).then((v) => [k, v]));
  const [sg, fc] = await Promise.all([
    Promise.allSettled(jobs),
    focus().then((v) => ({ ok: v }), (e) => ({ err: String(e.message || e) })),
  ]);
  const out = { at: new Date().toISOString(), focus: fc.ok || null, erros: [] };
  for (const r of sg) {
    if (r.status === 'fulfilled') {
      const [k, v] = r.value;
      const last = v[v.length - 1];
      out[k] = last ? { v: last.v, d: last.d } : null;
      if (k === 'dolar' && v.length > 1) out.dolar30 = v[0].v;
    } else out.erros.push(String(r.reason && r.reason.message));
  }
  if (fc.err) out.erros.push('focus ' + fc.err);
  if (!out.selic && !out.cdi && !out.ipca12) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'O Banco Central não respondeu agora. Tente de novo mais tarde.', erros: out.erros });
  }
  res.setHeader('Cache-Control', 'public, s-maxage=21600, stale-while-revalidate=86400');
  return res.status(200).json(out);
};
