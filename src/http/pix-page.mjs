import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { getSafeInfinitePayCheckoutUrl } from '../payment-urls.mjs';

const escHtml = (v = '') =>
  String(v).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

function readTlv(payload, start = 0) {
  const id = payload.slice(start, start + 2);
  const length = Number(payload.slice(start + 2, start + 4));
  if (!id || !Number.isFinite(length)) return null;
  const valueStart = start + 4;
  return { id, length, value: payload.slice(valueStart, valueStart + length), next: valueStart + length };
}

function extractPixKey(payload) {
  const merchant = readTlv(payload, 6);
  if (!merchant || merchant.id !== '26') return '';
  let cursor = 0;
  while (cursor < merchant.value.length) {
    const item = readTlv(merchant.value, cursor);
    if (!item) break;
    if (item.id === '01') return item.value;
    cursor = item.next;
  }
  return '';
}

function extractTopLevelValue(payload, wantedId) {
  let cursor = 0;
  while (cursor + 4 <= payload.length) {
    const item = readTlv(payload, cursor);
    if (!item || item.next > payload.length) break;
    if (item.id === wantedId) return item.value;
    cursor = item.next;
  }
  return '';
}

function extractPixDescription(payload) {
  const merchant = readTlv(payload, 6);
  if (!merchant || merchant.id !== '26') return '';
  let cursor = 0;
  while (cursor < merchant.value.length) {
    const item = readTlv(merchant.value, cursor);
    if (!item) break;
    if (item.id === '02') return item.value;
    cursor = item.next;
  }
  return '';
}

function safeScriptJson(value) {
  return JSON.stringify(String(value ?? ''))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// Só renderiza /pix?p=... quando o payload foi emitido pelo próprio sistema:
// o pedido (tx) precisa existir e a URL armazenada deve conter exatamente o mesmo payload.
// Impede que terceiros forjem links no domínio de pagamento com outra chave Pix.
export async function isIssuedPixLink(urlObj, orderStore) {
  try {
    const tx = String(urlObj.searchParams.get('tx') || '').trim();
    const provided = String(urlObj.searchParams.get('p') || '');
    if (!tx || !provided || !orderStore?.getOrder) return false;
    const order = await orderStore.getOrder(tx);
    if (!order?.paymentUrl) return false;
    const stored = String(new URL(order.paymentUrl).searchParams.get('p') || '');
    const a = Buffer.from(stored);
    const b = Buffer.from(provided);
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export async function renderPixPaymentPage(res, urlObj) {
  const encodedPayload = urlObj.searchParams.get('p') || '';
  let payload;
  try {
    payload = Buffer.from(encodedPayload, 'base64url').toString('utf8').trim();
  } catch {
    payload = '';
  }

  if (!payload || !payload.startsWith('000201') || payload.length > 512) {
    res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pagamento indisponível</title></head><body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#151515;color:#f3f5f6;font:500 16px system-ui,sans-serif"><main style="max-width:420px;padding:28px;text-align:center"><strong style="font-size:42px">×</strong><h1>Link Pix inválido</h1><p>Este link está incompleto ou expirou. Solicite uma nova cobrança.</p></main></body></html>`);
  }

  const payloadAmount = Number(extractTopLevelValue(payload, '54'));
  const rawAmount = Number.isFinite(payloadAmount) && payloadAmount > 0 ? payloadAmount : 0;
  const hasAmount = Number.isFinite(rawAmount) && rawAmount > 0;
  const amountText = hasAmount
    ? `R$ ${rawAmount.toFixed(2).replace('.', ',')}`
    : 'Valor livre';
  const merchantName = (extractTopLevelValue(payload, '59') || 'Atualyze').slice(0, 40);
  const description = extractPixDescription(payload).slice(0, 80);
  const pixKey = extractPixKey(payload).slice(0, 120);
  const checkoutUrl = urlObj.searchParams.get('c') || '';
  const safeCheckoutUrl = hasAmount ? getSafeInfinitePayCheckoutUrl(checkoutUrl) : '';
  const qrDataUrl = await QRCode.toDataURL(payload, { width: 420, margin: 1, color: { dark: '#182830', light: '#ffffff' } });
  const hasKey = Boolean(pixKey);

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#151515" />
  <meta name="description" content="Pagamento seguro por Pix ou InfinitePay." />
  <title>Pagamento · ${escHtml(merchantName)}</title>
  <style>
    :root { color-scheme: dark; --ink:#f3f5f6; --muted:#a5acb3; --line:rgba(165,172,179,.18); --panel:#1b1c1f; --accent:#70b393; --emerald:#4e8c6e; --petrol:#325563; --petrol-light:#457284; --deep:#151515; }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100dvh; color:var(--ink); font-family:"Plus Jakarta Sans",Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif; background:radial-gradient(circle at 20% 0%,#25404b 0,#151515 46%,#111214 100%); }
    body:before { content:""; position:fixed; inset:0; pointer-events:none; opacity:.2; background-image:linear-gradient(rgba(255,255,255,.025) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.025) 1px,transparent 1px); background-size:32px 32px; mask-image:linear-gradient(to bottom,#000,transparent 75%); }
    .shell { width:min(1080px,100%); margin:0 auto; padding:clamp(22px,5vw,64px) clamp(16px,4vw,32px); position:relative; }
    .brand { display:flex; align-items:center; gap:12px; margin-bottom:clamp(34px,7vw,72px); }
    .mark { display:grid; place-items:center; width:42px; height:42px; border-radius:14px; color:#ffffff; background:linear-gradient(135deg,var(--petrol),var(--emerald)); font-size:22px; font-weight:900; box-shadow:0 12px 30px rgba(78,140,110,.22); }
    .brand-name { font-size:14px; letter-spacing:.16em; text-transform:uppercase; font-weight:800; }
    .brand-sub { margin-top:3px; color:var(--muted); font-size:12px; }
    .layout { display:grid; grid-template-columns:minmax(0,1fr) minmax(330px,440px); gap:clamp(28px,7vw,88px); align-items:center; }
    .eyebrow { display:inline-flex; align-items:center; gap:8px; color:var(--accent); font-weight:800; font-size:12px; letter-spacing:.13em; text-transform:uppercase; }
    .eyebrow:before { content:""; width:8px; height:8px; border-radius:50%; background:var(--accent); box-shadow:0 0 0 6px rgba(112,179,147,.16); }
    h1 { margin:20px 0 14px; max-width:580px; font-size:clamp(34px,6vw,64px); line-height:.98; letter-spacing:-.055em; }
    .lead { max-width:510px; margin:0; color:#b8c2c8; font-size:clamp(16px,2vw,19px); line-height:1.55; }
    .summary { margin-top:30px; display:flex; flex-wrap:wrap; gap:10px; }
    .pill { border:1px solid var(--line); background:rgba(255,255,255,.04); border-radius:999px; padding:9px 13px; color:#d0d8dd; font-size:13px; }
    .card { padding:clamp(20px,4vw,30px); border:1px solid var(--line); border-radius:24px; background:linear-gradient(155deg,#222428,#1b1c1f); box-shadow:0 24px 64px rgba(0,0,0,.38),inset 0 1px rgba(255,255,255,.05); }
    .card-head { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:20px; }
    .card-label { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.13em; font-weight:800; }
    .secure { color:var(--accent); font-size:12px; white-space:nowrap; }
    .secure:before { content:"✓"; display:inline-grid; place-items:center; width:18px; height:18px; margin-right:5px; border-radius:50%; background:rgba(78,140,110,.2); }
    .amount { margin:6px 0 4px; font-size:clamp(32px,6vw,46px); font-weight:850; letter-spacing:-.055em; font-variant-numeric:tabular-nums; }
    .description { min-height:20px; margin:0 0 20px; color:var(--muted); font-size:14px; }
    .qr { display:grid; place-items:center; padding:14px; border-radius:18px; background:#fff; box-shadow:0 12px 32px rgba(0,0,0,.22); }
    .qr img { display:block; width:min(100%,290px); aspect-ratio:1; }
    .actions { display:grid; gap:10px; margin-top:18px; }
    button, .action { display:flex; align-items:center; justify-content:center; gap:9px; min-height:49px; width:100%; border:1px solid transparent; border-radius:12px; padding:13px 16px; font:700 14px inherit; text-decoration:none; cursor:pointer; transition:transform .16s ease,background .16s ease,border-color .16s ease; }
    button:hover, .action:hover { transform:translateY(-1px); }
    .primary { color:#ffffff; background:linear-gradient(135deg,var(--emerald),#3b7258); }
    .secondary { color:var(--ink); border-color:var(--line); background:rgba(255,255,255,.05); }
    .checkout { color:#ffffff; background:linear-gradient(135deg,var(--petrol-light),var(--petrol)); }
    .key-row { display:flex; align-items:center; gap:9px; margin-top:15px; padding:12px; border:1px solid var(--line); border-radius:12px; background:rgba(0,0,0,.2); }
    .key-label { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.1em; white-space:nowrap; }
    .key-value { min-width:0; overflow:hidden; text-overflow:ellipsis; color:#d9ece3; font:600 12px ui-monospace,SFMono-Regular,Menlo,monospace; }
    .tiny { margin:16px 0 0; color:#869098; font-size:11px; line-height:1.5; text-align:center; }
    .toast { position:fixed; left:50%; bottom:24px; transform:translate(-50%,20px); opacity:0; pointer-events:none; padding:11px 16px; border:1px solid rgba(112,179,147,.38); border-radius:999px; color:#e6f4ed; background:#162b22; box-shadow:0 12px 35px rgba(0,0,0,.35); transition:.2s ease; font-size:13px; font-weight:700; }
    .toast.show { opacity:1; transform:translate(-50%,0); }
    @media (prefers-color-scheme:light) {
      :root { color-scheme:light; --ink:#182024; --muted:#424e54; --line:#dfe5e9; --panel:#ffffff; --accent:#3b7258; --emerald:#3b7258; --petrol:#325563; --petrol-light:#25404b; --deep:#f4f6f7; }
      body { background:radial-gradient(circle at 20% 0%,#e8f0f3 0,#f4f6f7 48%,#eef2f4 100%); }
      .lead { color:#424e54; }
      .pill { background:#ffffff; color:#325563; }
      .card { background:#ffffff; box-shadow:0 16px 40px rgba(24,32,36,.08); }
      .secondary { background:#f4f6f7; color:#182024; border-color:#c5d0d6; }
      .key-row { background:#f7f9fa; }
      .key-value { color:#25404b; }
      .tiny { color:#5d6b72; }
      .toast { background:#25404b; color:#ffffff; border-color:#325563; }
    }
    @media (max-width:760px) { .shell { padding-top:22px; } .brand { margin-bottom:42px; } .layout { grid-template-columns:1fr; gap:34px; } h1 { max-width:440px; } .card { max-width:520px; width:100%; margin:0 auto; } }
    @media (max-width:400px) { .card { border-radius:20px; padding:18px; } .key-row { align-items:flex-start; flex-direction:column; gap:5px; } }
  </style>
</head>
<body>
  <main class="shell">
    <header class="brand"><div class="mark">A</div><div><div class="brand-name">Atualyze Pay</div><div class="brand-sub">Pagamento simples, claro e seguro</div></div></header>
    <section class="layout">
      <div class="intro"><div class="eyebrow">Pagamento protegido</div><h1>Escolha como deseja pagar.</h1><p class="lead">Use o QR Code, copie o código Pix ou abra o checkout InfinitePay. Tudo reunido em um só lugar para facilitar no celular ou no computador.</p><div class="summary"><span class="pill">Pix instantâneo</span><span class="pill">Checkout InfinitePay</span><span class="pill">Seguro e responsivo</span></div></div>
      <section class="card" aria-label="Detalhes do pagamento">
        <div class="card-head"><div><div class="card-label">Pagamento para</div><strong>${escHtml(merchantName)}</strong></div><div class="secure">Seguro</div></div>
        <div class="amount">${escHtml(amountText)}</div>
        <p class="description">${escHtml(description || 'Pagamento via Pix')}</p>
        <div class="qr"><img src="${qrDataUrl}" alt="QR Code Pix para pagamento" /></div>
        <div class="actions">
          <button class="primary" id="copy-code" type="button">▣&nbsp; Copiar código Pix</button>
          ${hasKey ? '<button class="secondary" id="copy-key" type="button">⌁&nbsp; Copiar chave Pix</button>' : ''}
          ${safeCheckoutUrl ? `<a class="action checkout" href="${escHtml(safeCheckoutUrl)}" target="_blank" rel="noopener">↗&nbsp; Pagar com InfinitePay</a>` : ''}
        </div>
        ${hasKey ? `<div class="key-row"><span class="key-label">Chave Pix</span><span class="key-value">${escHtml(pixKey)}</span></div>` : ''}
        <p class="tiny">Ao pagar, confira o nome do recebedor no seu banco antes de confirmar.</p>
      </section>
    </section>
  </main>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
  <script>
    const payload = ${safeScriptJson(payload)};
    const pixKey = ${safeScriptJson(pixKey)};
    const toast = document.getElementById('toast');
    let toastTimer;
    function showToast(message) { toast.textContent = message; toast.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), 2400); }
    async function copyText(value, label) {
      try { await navigator.clipboard.writeText(value); }
      catch { const area = document.createElement('textarea'); area.value = value; area.style.position = 'fixed'; area.style.opacity = '0'; document.body.append(area); area.select(); document.execCommand('copy'); area.remove(); }
      showToast(label + ' copiado');
    }
    document.getElementById('copy-code')?.addEventListener('click', () => copyText(payload, 'Código Pix'));
    document.getElementById('copy-key')?.addEventListener('click', () => copyText(pixKey, 'Chave Pix'));
  </script>
</body>
</html>`;

  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  return res.end(html);
}

export function renderPaymentLandingPage(res) {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="theme-color" content="#151515" />
  <meta name="description" content="Atualyze Pay: pagamentos simples, claros e seguros." />
  <title>Atualyze Pay · Pagamentos</title>
  <style>
    :root { color-scheme: dark; --ink:#f3f5f6; --muted:#a5acb3; --accent:#70b393; --emerald:#4e8c6e; --petrol:#325563; --line:rgba(165,172,179,.18); }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100dvh; display:grid; place-items:center; color:var(--ink); font-family:"Plus Jakarta Sans",Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif; background:radial-gradient(circle at 20% 0%,#25404b 0,#151515 48%,#111214 100%); }
    main { width:min(680px,100%); padding:clamp(28px,7vw,72px) clamp(20px,6vw,48px); text-align:center; }
    .mark { display:grid; place-items:center; width:58px; height:58px; margin:0 auto 22px; border-radius:18px; color:#ffffff; background:linear-gradient(135deg,var(--petrol),var(--emerald)); font-size:30px; font-weight:900; box-shadow:0 16px 40px rgba(78,140,110,.22); }
    .eyebrow { color:var(--accent); font-size:12px; font-weight:800; letter-spacing:.14em; text-transform:uppercase; }
    h1 { margin:16px 0 14px; font-size:clamp(36px,8vw,64px); line-height:1; letter-spacing:-.055em; }
    p { max-width:520px; margin:0 auto; color:var(--muted); font-size:clamp(16px,2.5vw,19px); line-height:1.55; }
    .card { margin:30px auto 0; padding:20px; max-width:480px; border:1px solid var(--line); border-radius:20px; background:#1b1c1f; }
    .card strong { display:block; margin-bottom:7px; }
    .card span { color:var(--muted); font-size:14px; line-height:1.5; }
    .hint { margin-top:24px; color:#869098; font-size:12px; }
    @media (prefers-color-scheme:light) {
      :root { color-scheme:light; --ink:#182024; --muted:#424e54; --accent:#3b7258; --emerald:#3b7258; --petrol:#325563; --line:#dfe5e9; }
      body { background:radial-gradient(circle at 20% 0%,#e8f0f3 0,#f4f6f7 48%,#eef2f4 100%); }
      .card { background:#ffffff; box-shadow:0 12px 32px rgba(24,32,36,.07); }
      .hint { color:#5d6b72; }
    }
  </style>
</head>
<body>
  <main>
    <div class="mark">A</div>
    <div class="eyebrow">Atualyze Pay</div>
    <h1>Pagamento simples e seguro.</h1>
    <p>Esta é a página pública de pagamentos da Atualyze. Para pagar, abra o link de cobrança recebido pelo WhatsApp.</p>
    <div class="card"><strong>Como funciona?</strong><span>O link de cobrança abrirá o QR Code Pix, a chave Pix, o código Pix e Cola e, quando disponível, o checkout InfinitePay.</span></div>
    <div class="hint">Nenhum dado de pagamento é solicitado nesta página inicial.</div>
  </main>
</body>
</html>`;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  return res.end(html);
}
