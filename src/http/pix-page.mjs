import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { getSafeInfinitePayCheckoutUrl } from '../payment-urls.mjs';
import {
  ATUALYZE_MARK_SVG,
  PAY_BASE_CSS,
  PAY_FONT_LINKS,
  PAY_SECURITY_HEADERS,
  THEME_INIT_SCRIPT,
  THEME_TOGGLE_BUTTON,
  THEME_TOGGLE_SCRIPT,
  renderPayStatusPage
} from './pay-theme.mjs';

const escHtml = (v = '') =>
  String(v).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

function readTlv(payload, start = 0) {
  const id = payload.slice(start, start + 2);
  const length = Number(payload.slice(start + 2, start + 4));
  if (!id || !Number.isFinite(length) || length < 0) return null;
  const valueStart = start + 4;
  if (valueStart + length > payload.length) return null;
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

function extractPixTxid(payload) {
  const additional = extractTopLevelValue(payload, '62');
  if (!additional) return '';
  let cursor = 0;
  while (cursor + 4 <= additional.length) {
    const item = readTlv(additional, cursor);
    if (!item) break;
    if (item.id === '05') return item.value;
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
    return renderPayStatusPage(res, {
      statusCode: 400,
      title: 'Link Pix inválido',
      message: 'Este link está incompleto ou expirou. Solicite uma nova cobrança pelo atendimento.'
    });
  }

  const payloadAmount = Number(extractTopLevelValue(payload, '54'));
  const rawAmount = Number.isFinite(payloadAmount) && payloadAmount > 0 ? payloadAmount : 0;
  const hasAmount = Number.isFinite(rawAmount) && rawAmount > 0;
  const amountText = hasAmount
    ? `R$ ${rawAmount.toFixed(2).replace('.', ',')}`
    : 'Valor livre';
  const merchantName = (extractTopLevelValue(payload, '59') || 'Atualyze').slice(0, 40);
  const merchantCity = extractTopLevelValue(payload, '60').slice(0, 30);
  const txid = extractPixTxid(payload).slice(0, 35);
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
  ${PAY_FONT_LINKS}
  ${THEME_INIT_SCRIPT}
  <style>
    ${PAY_BASE_CSS}

    .shell {
      width: min(920px, 100%);
      margin: 0 auto;
      padding: clamp(12px, 3vh, 32px) clamp(16px, 4vw, 28px) 44px;
    }

    .pay-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(320px, 392px);
      gap: clamp(24px, 5vw, 56px);
      align-items: start;
    }

    .summary-col {
      padding-top: 8px;
    }

    .meta-line {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--ink-muted);
      margin-bottom: 14px;
    }

    .meta-verified {
      color: var(--mint);
      font-weight: 600;
    }

    .amount-hero {
      margin: 0 0 8px;
      font-size: clamp(34px, 5vw, 48px);
      font-weight: 700;
      line-height: 1.04;
      letter-spacing: -0.04em;
      font-variant-numeric: tabular-nums;
    }

    .desc-hero {
      margin: 0 0 24px;
      font-size: 15.5px;
      line-height: 1.55;
      color: var(--ink-secondary);
      text-wrap: balance;
    }

    /* Lista de detalhes estilo Apple Settings (hairlines limpas, sem cards aninhados) */
    .detail-list {
      margin: 0;
      padding: 0;
      list-style: none;
      border-top: 1px solid var(--hairline);
    }

    .detail-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 16px;
      padding: 12px 0;
      border-bottom: 1px solid var(--hairline);
      font-size: 13.5px;
    }

    .detail-label {
      color: var(--ink-muted);
      flex-shrink: 0;
    }

    .detail-val {
      color: var(--ink);
      font-weight: 600;
      text-align: right;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .detail-val.mono {
      font-family: var(--font-mono);
      font-size: 12.5px;
      font-weight: 500;
    }

    .steps {
      margin-top: 22px;
      display: grid;
      gap: 10px;
    }

    .step {
      display: flex;
      align-items: baseline;
      gap: 10px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--ink-secondary);
    }

    .step-num {
      font-family: var(--font-mono);
      font-size: 11.5px;
      font-weight: 600;
      color: var(--ink-muted);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }

    /* Cartão principal de pagamento (Single Elevation) */
    .pay-card {
      background: var(--surface);
      border: 1px solid var(--hairline);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-card);
      padding: 20px;
    }

    .qr-frame {
      position: relative;
      display: grid;
      place-items: center;
      padding: 14px;
      border-radius: var(--radius-md);
      background: #ffffff;
      border: 1px solid var(--hairline);
      transition: transform 180ms var(--ease);
    }

    .qr-frame img {
      display: block;
      width: min(100%, 236px);
      height: auto;
      aspect-ratio: 1;
      border-radius: 6px;
      transition: width 180ms var(--ease);
    }

    .qr-frame.is-zoomed img {
      width: min(100%, 310px);
    }

    .qr-tools {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 10px;
    }

    .qr-tool-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--ink-muted);
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: color 140ms var(--ease), background 140ms var(--ease);
    }

    .qr-tool-btn:hover {
      color: var(--ink);
      background: var(--surface-subtle);
    }

    .actions {
      display: grid;
      gap: 8px;
      margin-top: 14px;
    }

    .btn-primary,
    .btn-secondary,
    .btn-checkout {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 46px;
      width: 100%;
      padding: 0 16px;
      border-radius: var(--radius-md);
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      white-space: nowrap;
      transition: background 150ms var(--ease), border-color 150ms var(--ease), transform 150ms var(--ease), color 150ms var(--ease);
    }

    .btn-primary {
      border: 0;
      background: var(--emerald);
      color: #ffffff;
    }

    .btn-primary:hover { background: var(--emerald-hover); }
    .btn-primary:active,
    .btn-secondary:active,
    .btn-checkout:active { transform: scale(0.985); }

    .btn-secondary {
      border: 1px solid var(--hairline-strong);
      background: var(--surface-subtle);
      color: var(--ink);
    }

    .btn-secondary:hover {
      background: var(--surface-elevated);
      border-color: var(--ink-muted);
    }

    .btn-checkout {
      border: 0;
      background: var(--petrol);
      color: #ffffff;
    }

    .btn-checkout:hover { background: var(--petrol-hover); }

    .secondary-row {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 8px;
    }

    .btn-icon-action {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 46px;
      min-height: 46px;
      padding: 0 12px;
      border-radius: var(--radius-md);
      border: 1px solid var(--hairline-strong);
      background: var(--surface-subtle);
      color: var(--ink-secondary);
      cursor: pointer;
      transition: color 140ms var(--ease), border-color 140ms var(--ease), transform 140ms var(--ease);
    }

    .btn-icon-action:hover {
      color: var(--ink);
      border-color: var(--ink-muted);
    }

    .code-disclosure {
      margin-top: 14px;
      border-top: 1px solid var(--hairline);
      padding-top: 12px;
    }

    .code-disclosure summary {
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--ink-muted);
      cursor: pointer;
      user-select: none;
    }

    .code-disclosure summary::-webkit-details-marker { display: none; }
    .code-disclosure summary:hover { color: var(--ink); }

    .code-box {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: var(--radius-sm);
      background: var(--surface-subtle);
      border: 1px solid var(--hairline);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.5;
      color: var(--ink-secondary);
      word-break: break-all;
      user-select: all;
    }

    .card-footnote {
      margin: 14px 0 0;
      font-size: 12px;
      line-height: 1.5;
      color: var(--ink-muted);
      text-align: center;
    }

    @media (max-width: 780px) {
      .topbar-meta { display: none; }
      .pay-grid {
        grid-template-columns: 1fr;
        gap: 20px;
      }
      .summary-col { padding-top: 0; }
      .steps { display: none; }
      .pay-card { max-width: 460px; width: 100%; margin: 0 auto; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a href="/" class="brand-link">${ATUALYZE_MARK_SVG}<span class="brand-wordmark">Atualyze Pay</span></a>
    <div class="topbar-right">
      <span class="topbar-meta">Cobrança verificada</span>
      ${THEME_TOGGLE_BUTTON}
    </div>
  </header>

  <main class="shell">
    <div class="pay-grid">
      <section class="summary-col" aria-label="Resumo da cobrança">
        <div class="meta-line">
          <span class="meta-verified">Pagamento protegido</span>
          <span aria-hidden="true">·</span>
          <span>Pix instantâneo</span>
          ${safeCheckoutUrl ? '<span aria-hidden="true">·</span><span>InfinitePay</span>' : ''}
        </div>

        <h1 class="amount-hero">${escHtml(amountText)}</h1>
        <p class="desc-hero">${escHtml(description || 'Pagamento via Pix para ' + merchantName)}</p>

        <ul class="detail-list">
          <li class="detail-row">
            <span class="detail-label">Recebedor</span>
            <span class="detail-val">${escHtml(merchantName)}</span>
          </li>
          ${merchantCity ? `<li class="detail-row"><span class="detail-label">Cidade</span><span class="detail-val">${escHtml(merchantCity)}</span></li>` : ''}
          ${hasKey ? `<li class="detail-row"><span class="detail-label">Chave Pix</span><span class="detail-val mono">${escHtml(pixKey)}</span></li>` : ''}
          ${txid ? `<li class="detail-row"><span class="detail-label">Identificador</span><span class="detail-val mono">${escHtml(txid)}</span></li>` : ''}
        </ul>

        <div class="steps" aria-label="Como pagar">
          <div class="step"><span class="step-num">01</span><span>Escaneie o QR Code ou toque em <strong>Copiar código Pix</strong>.</span></div>
          <div class="step"><span class="step-num">02</span><span>Abra o aplicativo do seu banco na opção Pix Copia e Cola.</span></div>
          <div class="step"><span class="step-num">03</span><span>Confira o nome do recebedor (<strong>${escHtml(merchantName)}</strong>) e conclua.</span></div>
        </div>
      </section>

      <section class="pay-card" aria-label="Ações de pagamento">
        <div class="qr-frame" id="qr-frame">
          <img id="qr-img" src="${qrDataUrl}" alt="QR Code Pix para pagamento" />
        </div>

        <div class="qr-tools">
          <button type="button" class="qr-tool-btn" id="zoom-qr" aria-pressed="false">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>
            <span id="zoom-qr-label">Ampliar QR</span>
          </button>
          <a class="qr-tool-btn" href="${qrDataUrl}" download="pix-${escHtml(txid || 'atualyze')}.png">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            <span>Salvar imagem</span>
          </a>
        </div>

        <div class="actions">
          <button class="btn-primary" id="copy-code" type="button">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            <span id="copy-code-label">Copiar código Pix</span>
          </button>

          ${hasKey
            ? `<div class="secondary-row">
                <button class="btn-secondary" id="copy-key" type="button">Copiar chave Pix</button>
                <button class="btn-icon-action" id="share-btn" type="button" title="Compartilhar cobrança" aria-label="Compartilhar cobrança">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
                </button>
              </div>`
            : `<button class="btn-secondary" id="share-btn" type="button">Compartilhar cobrança</button>`}

          ${safeCheckoutUrl
            ? `<a class="btn-checkout" href="${escHtml(safeCheckoutUrl)}" target="_blank" rel="noopener noreferrer">
                <span>Pagar com InfinitePay</span>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/></svg>
              </a>`
            : ''}
        </div>

        <details class="code-disclosure">
          <summary>
            <span>Ver código Pix Copia e Cola</span>
            <span aria-hidden="true">▾</span>
          </summary>
          <div class="code-box">${escHtml(payload)}</div>
        </details>

        <p class="card-footnote">Confira o nome do recebedor no seu banco antes de confirmar.</p>
      </section>
    </div>
  </main>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>

  <script>
    ${THEME_TOGGLE_SCRIPT}
    (function() {
      var payload = ${safeScriptJson(payload)};
      var pixKey = ${safeScriptJson(pixKey)};
      var merchantName = ${safeScriptJson(merchantName)};
      var amountText = ${safeScriptJson(amountText)};
      var toast = document.getElementById('toast');
      var copyBtn = document.getElementById('copy-code');
      var copyLabel = document.getElementById('copy-code-label');
      var copyKeyBtn = document.getElementById('copy-key');
      var shareBtn = document.getElementById('share-btn');
      var zoomBtn = document.getElementById('zoom-qr');
      var zoomLabel = document.getElementById('zoom-qr-label');
      var qrFrame = document.getElementById('qr-frame');
      var toastTimer;
      var resetCopyTimer;

      function showToast(message) {
        toast.textContent = message;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function() { toast.classList.remove('show'); }, 2400);
      }

      async function copyText(value, label) {
        try {
          await navigator.clipboard.writeText(value);
        } catch (e) {
          var area = document.createElement('textarea');
          area.value = value;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.append(area);
          area.select();
          document.execCommand('copy');
          area.remove();
        }
        try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) {}
        showToast(label + ' copiado');
      }

      if (copyBtn) {
        copyBtn.addEventListener('click', function() {
          copyText(payload, 'Código Pix');
          if (copyLabel) {
            copyLabel.textContent = 'Código Pix copiado';
            clearTimeout(resetCopyTimer);
            resetCopyTimer = setTimeout(function() { copyLabel.textContent = 'Copiar código Pix'; }, 2400);
          }
        });
      }

      if (copyKeyBtn) {
        copyKeyBtn.addEventListener('click', function() {
          copyText(pixKey, 'Chave Pix');
        });
      }

      if (zoomBtn && qrFrame) {
        zoomBtn.addEventListener('click', function() {
          var zoomed = qrFrame.classList.toggle('is-zoomed');
          zoomBtn.setAttribute('aria-pressed', String(zoomed));
          if (zoomLabel) zoomLabel.textContent = zoomed ? 'Reduzir QR' : 'Ampliar QR';
        });
      }

      if (shareBtn) {
        shareBtn.addEventListener('click', async function() {
          var shareData = {
            title: 'Pagamento · ' + merchantName,
            text: 'Link de pagamento (' + amountText + ') — ' + merchantName,
            url: window.location.href
          };
          if (navigator.share) {
            try { await navigator.share(shareData); return; } catch (e) {}
          }
          copyText(window.location.href, 'Link da cobrança');
        });
      }
    })();
  </script>
</body>
</html>`;

  res.writeHead(200, PAY_SECURITY_HEADERS);
  return res.end(html);
}

export function renderPaymentLandingPage(res) {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#151515" />
  <meta name="description" content="Atualyze Pay: pagamentos simples, claros e seguros." />
  <title>Atualyze Pay · Pagamentos</title>
  ${PAY_FONT_LINKS}
  ${THEME_INIT_SCRIPT}
  <style>
    ${PAY_BASE_CSS}
    .landing-wrap {
      min-height: calc(100dvh - 88px);
      display: grid;
      place-items: center;
      padding: 24px clamp(16px, 4vw, 28px) 56px;
    }
    .landing-card {
      width: min(520px, 100%);
      padding: 32px 28px;
      border-radius: var(--radius-lg);
      background: var(--surface);
      border: 1px solid var(--hairline);
      box-shadow: var(--shadow-card);
    }
    .kicker {
      font-size: 13px;
      font-weight: 600;
      color: var(--mint);
      margin-bottom: 10px;
    }
    h1 {
      margin: 0 0 12px;
      font-size: clamp(28px, 5vw, 38px);
      font-weight: 700;
      line-height: 1.08;
      letter-spacing: -0.035em;
      text-wrap: balance;
    }
    p {
      margin: 0;
      font-size: 15px;
      line-height: 1.6;
      color: var(--ink-secondary);
    }
    .info-block {
      margin-top: 22px;
      padding-top: 18px;
      border-top: 1px solid var(--hairline);
    }
    .info-block strong {
      display: block;
      margin-bottom: 6px;
      font-size: 14px;
      font-weight: 600;
    }
    .info-block span {
      display: block;
      font-size: 13.5px;
      line-height: 1.55;
      color: var(--ink-secondary);
    }
    .hint {
      margin-top: 18px;
      font-size: 12px;
      color: var(--ink-muted);
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a href="/" class="brand-link">${ATUALYZE_MARK_SVG}<span class="brand-wordmark">Atualyze Pay</span></a>
    <div class="topbar-right">
      <span class="topbar-meta">Pagamentos</span>
      ${THEME_TOGGLE_BUTTON}
    </div>
  </header>
  <main class="landing-wrap">
    <section class="landing-card" aria-labelledby="landing-title">
      <div class="kicker">Atualyze Pay</div>
      <h1 id="landing-title">Pagamento simples e seguro.</h1>
      <p>Esta é a página pública de pagamentos da Atualyze. Para pagar, abra o link de cobrança recebido pelo WhatsApp.</p>
      <div class="info-block">
        <strong>Como funciona</strong>
        <span>O link de cobrança abrirá o QR Code Pix, a chave Pix, o código Pix Copia e Cola e, quando disponível, o checkout InfinitePay.</span>
      </div>
      <div class="hint">Nenhum dado de pagamento é solicitado nesta página inicial.</div>
    </section>
  </main>
  <script>${THEME_TOGGLE_SCRIPT}</script>
</body>
</html>`;
  res.writeHead(200, PAY_SECURITY_HEADERS);
  return res.end(html);
}
