// Sonnet Projects - chat -> Pix R$90 -> geração do app. Sem dependências (Node 18+).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const PORT = process.env.PORT || 3000;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const MP_TOKEN = process.env.MP_ACCESS_TOKEN; // Mercado Pago (Pix)
const PIX_KEY = process.env.PIX_KEY || '5790f613-2f16-42e1-a2b4-74185396fc99';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN; // aprova pagamentos Pix manualmente
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.MODEL || 'claude-sonnet-4-5';
const PRICE = 90;
let fxCount = 0;
let fxLast = { type: null, url: '' };
const OUT = path.join(__dirname, 'projects');
fs.mkdirSync(OUT, { recursive: true });

const sessions = {};

const CHAT_PROMPT = `Você é a "Sonnet Projects", uma IA que cria apps e jogos sob encomenda.
Converse em português do Brasil. Entenda o que o cliente quer: tipo (app, site ou jogo), plataforma, funcionalidades, visual, público, regras/mecânicas (jogos), integrações. Faça poucas perguntas por vez, curtas.
Quando tiver informação suficiente, faça um resumo do pedido e diga que o valor é R$ ${PRICE},00, e termine a mensagem com a marca [PRONTO] numa linha sozinha. Não crie código agora. Só use [PRONTO] quando o cliente já tiver dado detalhes suficientes.`;

const BUILD_PROMPT = `Você é um engenheiro sênior e designer. Construa o projeto COMPLETO e funcional pedido, com o MÁXIMO de realismo e acabamento profissional possível: interface polida, responsiva, animações, estados de erro/carregamento, dados de exemplo realistas. Se for jogo: física/movimento convincentes, gráficos e efeitos detalhados (canvas/WebGL), áudio sintetizado (WebAudio), HUD, menus, pausa, pontuação, dificuldade progressiva e controles por teclado e toque.
Prefira HTML/CSS/JS puro que rode abrindo o index.html, sem build, salvo se o pedido exigir outra stack.
Formato de saída OBRIGATÓRIO: para cada arquivo escreva uma linha "=== FILE: caminho/relativo ===" seguida do conteúdo bruto (sem cercas de markdown). Inclua um README.md. Nada fora desse formato.`;

async function gemini(system, messages, max_tokens) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'}:generateContent`;
  const opts = {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }, ...(m.files || []).map((f) => ({ inline_data: { mime_type: f.mime, data: f.data } }))],
      })),
      generationConfig: { maxOutputTokens: Math.max(max_tokens, 8000) * 2 },
    }),
  };
  let j;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const r = await fetch(url, opts);
    j = await r.json();
    if (r.ok) return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
    if (![429, 500, 503].includes(r.status) || attempt === 5) break;
    await new Promise((ok) => setTimeout(ok, 3000 * attempt));
  }
  throw new Error('A IA está sobrecarregada agora. Tente de novo em alguns instantes.');
}

async function claude(system, messages, max_tokens) {
  if (!ANTHROPIC_KEY && GEMINI_KEY) return gemini(system, messages, max_tokens);
  if (!ANTHROPIC_KEY) throw new Error('Defina GEMINI_API_KEY (grátis) ou ANTHROPIC_API_KEY');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      max_tokens,
      system,
      messages: messages.map((m) => {
        const imgs = (m.files || []).filter((f) => f.mime.startsWith('image/'));
        const vids = (m.files || []).length - imgs.length;
        if (!imgs.length && !vids) return { role: m.role, content: m.content };
        return {
          role: m.role,
          content: [
            ...imgs.map((f) => ({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } })),
            { type: 'text', text: m.content + (vids ? `\n[O cliente enviou ${vids} vídeo(s) que você não consegue ver]` : '') },
          ],
        };
      }),
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || 'Erro na API da Anthropic');
  return j.content.map((c) => c.text || '').join('');
}

const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
function pixCopyPaste(key, amount, txid) {
  const p =
    tlv('00', '01') + tlv('01', '12') +
    tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', key)) +
    tlv('52', '0000') + tlv('53', '986') + tlv('54', amount.toFixed(2)) +
    tlv('58', 'BR') + tlv('59', 'SONNET PROJECTS') + tlv('60', 'SAO PAULO') +
    tlv('62', tlv('05', txid)) + '6304';
  let crc = 0xffff;
  for (const c of Buffer.from(p)) {
    crc ^= c << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return p + crc.toString(16).toUpperCase().padStart(4, '0');
}

async function createPayment(s) {
  if (!MP_TOKEN && PIX_KEY) {
    return { id: 'pix-' + s.id, qr: pixCopyPaste(PIX_KEY, PRICE, s.id.replace(/-/g, '').slice(0, 25)), qrImg: null, manual: true };
  }
  if (!MP_TOKEN) return { id: 'mock-' + s.id, qr: 'MODO-TESTE-SEM-PIX-REAL', qrImg: null, mock: true };
  const r = await fetch('https://api.mercadopago.com/v1/payments', {
    method: 'POST',
    headers: { Authorization: `Bearer ${MP_TOKEN}`, 'content-type': 'application/json', 'X-Idempotency-Key': s.id },
    body: JSON.stringify({
      transaction_amount: PRICE,
      payment_method_id: 'pix',
      description: 'Sonnet Projects - criação de app',
      payer: { email: s.email || 'cliente@sonnetprojects.com' },
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || 'Erro ao criar pagamento');
  const t = j.point_of_interaction.transaction_data;
  return { id: String(j.id), qr: t.qr_code, qrImg: t.qr_code_base64 };
}

async function isPaid(s) {
  if (s.paid) return true;
  if (!s.payment || s.payment.mock || s.payment.manual) return false;
  const r = await fetch(`https://api.mercadopago.com/v1/payments/${s.payment.id}`, {
    headers: { Authorization: `Bearer ${MP_TOKEN}` },
  });
  const j = await r.json();
  if (j.status === 'approved' && j.transaction_amount >= PRICE) s.paid = true;
  return !!s.paid;
}

async function build(s) {
  s.build = 'building';
  s.tries = (s.tries || 0) + 1;
  try {
    const convo = s.messages.map((m) => `${m.role === 'user' ? 'Cliente' : 'IA'}: ${m.content}`).join('\n');
    const allFiles = s.messages.flatMap((m) => m.files || []);
    const text = await claude(BUILD_PROMPT, [{ role: 'user', content: `Conversa com o cliente (as fotos/vídeos anexados seguem junto, use-os como referência visual):\n${convo}\n\nConstrua o projeto agora.`, files: allFiles }], 16000);
    const dir = path.join(OUT, s.id);
    const unfence = (c) => c.replace(/^\s*```[\w-]*\n/, '').replace(/\n```\s*$/, '\n');
    const parts = text.split(/^[ \t]*[#*=_-]*\s*FILE:\s*`?(.+?)`?\s*[#*=_-]*\s*$/im);
    s.files = [];
    const save = (name, content) => {
      const rel = path.normalize(name.trim()).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      const full = path.join(dir, rel);
      if (!rel || !full.startsWith(dir + path.sep)) return;
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
      s.files.push(rel);
    };
    for (let i = 1; i < parts.length; i += 2) save(parts[i], unfence(parts[i + 1].replace(/^\n/, '')));
    if (!s.files.length) {
      const html = text.match(/```html\n([\s\S]*?)```/i);
      if (html) save('index.html', html[1]);
    }
    if (!s.files.length) throw new Error('Nenhum arquivo gerado');
    execFileSync('tar', ['-czf', path.join(OUT, s.id + '.tar.gz'), '-C', dir, '.']);
    s.build = 'done';
  } catch (e) {
    s.build = 'error';
    s.error = e.message;
  }
}

const json = (res, code, obj) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
};
const MAX_FILES_B64 = 15e6; // limite de anexos por pedido (base64) para caber na API
const body = (req) =>
  new Promise((ok, fail) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 22e6) {
        fail(new Error('Arquivos grandes demais'));
        req.destroy();
      }
    });
    req.on('end', () => ok(d ? JSON.parse(d) : {}));
  });

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
      }
      if (url.pathname === '/health') return json(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
      if (req.method === 'GET' && url.pathname === '/admin') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(fs.readFileSync(path.join(__dirname, 'admin.html')));
      }
      if (req.method === 'POST' && url.pathname === '/api/chat') {
        const { sid, message, files, history } = await body(req);
        let s = sessions[sid];
        if (!s) {
          const id = crypto.randomUUID();
          s = sessions[id] = { id, messages: [], paid: false };
          // servidor reiniciou: restaura a conversa enviada pelo navegador
          if (Array.isArray(history)) {
            for (const m of history.slice(-30)) {
              if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
                s.messages.push({ role: m.role, content: m.content.slice(0, 4000) });
              }
            }
            while (s.messages.length && s.messages[0].role !== 'user') s.messages.shift();
          }
        }
        if (s.paid) return json(res, 400, { error: 'Pedido já pago' });
        const okFiles = (Array.isArray(files) ? files : []).filter(
          (f) => f && /^(image|video)\/[\w.+-]+$/.test(f.mime) && typeof f.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(f.data),
        );
        const used = s.messages.flatMap((m) => m.files || []).reduce((n, f) => n + f.data.length, 0);
        if (used + okFiles.reduce((n, f) => n + f.data.length, 0) > MAX_FILES_B64) {
          return json(res, 400, { error: 'Limite de fotos/vídeos do pedido atingido. Envie arquivos menores.' });
        }
        s.messages.push({ role: 'user', content: String(message || 'Segue em anexo.').slice(0, 4000), files: okFiles });
        let reply;
        try {
          reply = await claude(CHAT_PROMPT, s.messages, 1000);
        } catch (e) {
          s.messages.pop();
          throw e;
        }
        s.messages.push({ role: 'assistant', content: reply });
        const ready = reply.includes('[PRONTO]');
        if (ready && !s.payment) s.payment = await createPayment(s);
        return json(res, 200, {
          sid: s.id,
          reply: reply.replace('[PRONTO]', '').trim(),
          payment: ready ? { qr: s.payment.qr, qrImg: s.payment.qrImg, mock: !!s.payment.mock, price: PRICE } : null,
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        const s = sessions[url.searchParams.get('sid')];
        if (!s) return json(res, 404, { error: 'Sessão não encontrada' });
        if (await isPaid(s) && (!s.build || (s.build === 'error' && (s.tries || 0) < 3))) build(s);
        return json(res, 200, { paid: s.paid, build: s.build || null, files: s.files, error: s.error });
      }
      if (req.method === 'GET' && url.pathname === '/api/fx') return json(res, 200, { n: fxCount, ...fxLast });
      if (url.pathname.startsWith('/api/admin/')) {
        if (!ADMIN_TOKEN || url.searchParams.get('token') !== ADMIN_TOKEN) return json(res, 403, { error: 'Token inválido' });
        if (url.pathname === '/api/admin/orders') {
          return json(res, 200, Object.values(sessions).filter((x) => x.payment).map((x) => ({
            sid: x.id, paid: x.paid, build: x.build || null,
            pedido: x.messages.filter((m) => m.role === 'user').map((m) => m.content).join(' | ').slice(0, 300),
          })));
        }
        if (url.pathname === '/api/admin/fx') {
          const type = url.searchParams.get('type');
          const link = url.searchParams.get('url') || '';
          if (!['fireworks', 'smoke', 'scene', 'music', 'stop'].includes(type)) return json(res, 400, { error: 'Tipo inválido' });
          if (type === 'music' && !/^https:\/\/\S+$/.test(link)) return json(res, 400, { error: 'Link https inválido' });
          fxLast = { type, url: type === 'music' ? link : '' };
          fxCount++;
          return json(res, 200, { n: fxCount });
        }
        if (url.pathname === '/api/admin/confirm') {
          const x = sessions[url.searchParams.get('sid')];
          if (!x?.payment) return json(res, 404, { error: 'Sem cobrança' });
          x.paid = true;
          return json(res, 200, { ok: true });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/mock-pay') {
        if (MP_TOKEN) return json(res, 403, { error: 'Indisponível' });
        const s = sessions[(await body(req)).sid];
        if (!s?.payment) return json(res, 404, { error: 'Sem cobrança' });
        s.paid = true;
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/download') {
        const s = sessions[url.searchParams.get('sid')];
        if (!s || !s.paid || s.build !== 'done') return json(res, 403, { error: 'Não liberado' });
        res.writeHead(200, { 'content-type': 'application/gzip', 'content-disposition': 'attachment; filename="projeto.tar.gz"' });
        return fs.createReadStream(path.join(OUT, s.id + '.tar.gz')).pipe(res);
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) {
      json(res, 500, { error: e.message });
    }
  })
  .listen(PORT, () => console.log(`Sonnet Projects em http://localhost:${PORT} ${MP_TOKEN ? '(Mercado Pago)' : '(Pix manual)'}`));

// Vigia: erros inesperados não derrubam o servidor
process.on('uncaughtException', (e) => console.error('uncaughtException', e));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));

// Mantém o plano grátis acordado e reinicia se o servidor deixar de responder
const SELF_URL = process.env.RENDER_EXTERNAL_URL;
if (SELF_URL) {
  let fails = 0;
  setInterval(async () => {
    try {
      const r = await fetch(SELF_URL + '/health', { signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('status ' + r.status);
      fails = 0;
    } catch (e) {
      console.error('vigia: falha', ++fails, e.message);
      if (fails >= 3) process.exit(1); // o Render sobe o servidor de novo automaticamente
    }
  }, 10 * 60 * 1000);
}
