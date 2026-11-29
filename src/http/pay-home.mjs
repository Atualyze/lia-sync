import {
  ATUALYZE_MARK_SVG,
  PAY_BASE_CSS,
  PAY_FONT_LINKS,
  PAY_SECURITY_HEADERS,
  THEME_INIT_SCRIPT,
  THEME_TOGGLE_BUTTON,
  THEME_TOGGLE_SCRIPT
} from './pay-theme.mjs';

export function renderPayHomePage(res) {
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#151515" />
  <meta name="description" content="Portal público de pagamentos da Atualyze. Abra seu link de cobrança ou verifique um código Pix com segurança." />
  <title>Atualyze Pay · Portal de pagamentos</title>
  ${PAY_FONT_LINKS}
  ${THEME_INIT_SCRIPT}
  <style>
    ${PAY_BASE_CSS}

    .shell {
      width: min(820px, 100%);
      margin: 0 auto;
      padding: clamp(20px, 5vh, 52px) clamp(16px, 4vw, 28px) 44px;
    }

    .hero {
      max-width: 640px;
      margin-bottom: 28px;
    }

    .kicker {
      font-size: 13px;
      font-weight: 600;
      color: var(--mint);
      margin-bottom: 10px;
    }

    h1 {
      margin: 0 0 12px;
      font-size: clamp(30px, 4.6vw, 44px);
      font-weight: 700;
      line-height: 1.08;
      letter-spacing: -0.035em;
      text-wrap: balance;
    }

    .lead {
      margin: 0;
      font-size: 15.5px;
      line-height: 1.6;
      color: var(--ink-secondary);
      max-width: 58ch;
    }

    /* Superfície única (Single Elevation Apple Card) */
    .portal-card {
      background: var(--surface);
      border: 1px solid var(--hairline);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-card);
      overflow: hidden;
    }

    .resolver {
      padding: 22px 24px;
      border-bottom: 1px solid var(--hairline);
    }

    .resolver-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 12px;
    }

    .resolver-label {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--ink);
    }

    .resolver-hint {
      font-size: 12px;
      color: var(--ink-muted);
    }

    .resolver-form {
      display: flex;
      align-items: stretch;
      gap: 8px;
    }

    .input-wrap {
      position: relative;
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
    }

    .resolver-input {
      width: 100%;
      min-height: 44px;
      padding: 0 74px 0 14px;
      border-radius: var(--radius-md);
      border: 1px solid var(--hairline-strong);
      background: var(--surface-subtle);
      color: var(--ink);
      font-family: var(--font-sans);
      font-size: 14px;
      transition: border-color 150ms var(--ease), background 150ms var(--ease);
    }

    .resolver-input::placeholder {
      color: var(--ink-muted);
    }

    .resolver-input:focus {
      outline: none;
      border-color: var(--emerald);
      background: var(--surface);
    }

    .paste-btn {
      position: absolute;
      right: 6px;
      height: 32px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid var(--hairline);
      background: var(--surface);
      color: var(--ink-secondary);
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: color 140ms var(--ease), border-color 140ms var(--ease);
    }

    .paste-btn:hover {
      color: var(--ink);
      border-color: var(--hairline-strong);
    }

    .open-btn {
      min-height: 44px;
      padding: 0 20px;
      border: 0;
      border-radius: var(--radius-md);
      background: var(--emerald);
      color: #ffffff;
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background 150ms var(--ease), transform 150ms var(--ease);
    }

    .open-btn:hover { background: var(--emerald-hover); }
    .open-btn:active { transform: scale(0.98); }

    .resolver-feedback {
      margin-top: 10px;
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--ink-secondary);
      display: none;
    }

    .resolver-feedback.is-error {
      display: block;
      color: var(--danger);
    }

    .resolver-feedback.is-info {
      display: block;
      color: var(--mint);
    }

    /* Inspetor inteligente local de código Pix (000201...) */
    .pix-inspect {
      display: none;
      margin-top: 14px;
      padding-top: 14px;
      border-top: 1px solid var(--hairline);
    }

    .pix-inspect.is-visible { display: block; }

    .pix-inspect-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
    }

    .pix-inspect-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mint);
    }

    .pix-inspect-clear {
      background: transparent;
      border: 0;
      padding: 2px 6px;
      font-family: var(--font-sans);
      font-size: 12px;
      color: var(--ink-muted);
      cursor: pointer;
    }

    .pix-inspect-clear:hover { color: var(--ink); }

    .inspect-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px 18px;
    }

    .inspect-cell {
      min-width: 0;
    }

    .inspect-key {
      display: block;
      font-size: 11.5px;
      color: var(--ink-muted);
      margin-bottom: 2px;
    }

    .inspect-val {
      display: block;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--ink);
      font-variant-numeric: tabular-nums;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .inspect-val.is-mono {
      font-family: var(--font-mono);
      font-size: 12.5px;
      font-weight: 500;
    }

    /* Métodos separados por hairlines (sem cards aninhados) */
    .methods {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      border-bottom: 1px solid var(--hairline);
    }

    .method {
      padding: 20px 24px;
    }

    .method + .method {
      border-left: 1px solid var(--hairline);
    }

    .method-head {
      display: flex;
      align-items: center;
      gap: 9px;
      margin-bottom: 6px;
    }

    .method-icon {
      color: var(--mint);
      flex-shrink: 0;
    }

    .method:nth-child(2) .method-icon {
      color: var(--petrol-hover);
    }

    .method h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.015em;
    }

    .method p {
      margin: 0;
      font-size: 13.5px;
      line-height: 1.55;
      color: var(--ink-secondary);
    }

    .safety-row {
      padding: 16px 24px;
      background: var(--surface-subtle);
      display: flex;
      align-items: flex-start;
      gap: 10px;
      font-size: 13px;
      line-height: 1.55;
      color: var(--ink-secondary);
    }

    .safety-row svg {
      flex-shrink: 0;
      margin-top: 2px;
      color: var(--ink-muted);
    }

    .safety-row strong {
      color: var(--ink);
      font-weight: 600;
    }

    footer {
      margin-top: 22px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px 16px;
      font-size: 12px;
      color: var(--ink-muted);
    }

    @media (max-width: 640px) {
      .topbar-meta { display: none; }
      .resolver { padding: 18px; }
      .resolver-head { flex-direction: column; gap: 2px; }
      .resolver-form { flex-direction: column; }
      .open-btn { width: 100%; }
      .methods { grid-template-columns: 1fr; }
      .method { padding: 18px; }
      .method + .method { border-left: 0; border-top: 1px solid var(--hairline); }
      .safety-row { padding: 15px 18px; }
      .inspect-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a href="/" class="brand-link">${ATUALYZE_MARK_SVG}<span class="brand-wordmark">Atualyze Pay</span></a>
    <div class="topbar-right">
      <span class="topbar-meta">Portal de pagamentos</span>
      ${THEME_TOGGLE_BUTTON}
    </div>
  </header>

  <main class="shell">
    <section class="hero" aria-labelledby="title">
      <div class="kicker">Atualyze Pay · Pagamentos</div>
      <h1 id="title">Pagamentos simples, em um só lugar.</h1>
      <p class="lead">Este é o portal público de pagamentos da Atualyze. Abra o link de cobrança recebido pelo nosso atendimento ou cole o código abaixo para continuar.</p>
    </section>

    <section class="portal-card" aria-label="Acesso e informações de pagamento">
      <div class="resolver">
        <div class="resolver-head">
          <label class="resolver-label" for="charge-input">Abrir cobrança ou conferir Pix</label>
          <span class="resolver-hint">Link, código curto ou Pix Copia e Cola</span>
        </div>
        <form class="resolver-form" id="resolver-form" novalidate>
          <div class="input-wrap">
            <input
              id="charge-input"
              class="resolver-input"
              type="text"
              inputmode="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="Cole o link da cobrança, código de 16 caracteres ou código Pix"
              aria-describedby="resolver-feedback"
            />
            <button type="button" class="paste-btn" id="paste-btn">Colar</button>
          </div>
          <button type="submit" class="open-btn" id="open-btn">Continuar</button>
        </form>
        <div id="resolver-feedback" class="resolver-feedback" role="status" aria-live="polite"></div>

        <div id="pix-inspect" class="pix-inspect" aria-live="polite">
          <div class="pix-inspect-head">
            <span class="pix-inspect-title">Dados lidos do código Pix (verificação local)</span>
            <button type="button" class="pix-inspect-clear" id="inspect-clear">Limpar</button>
          </div>
          <div class="inspect-grid">
            <div class="inspect-cell"><span class="inspect-key">Recebedor</span><span class="inspect-val" id="ins-merchant">—</span></div>
            <div class="inspect-cell"><span class="inspect-key">Valor</span><span class="inspect-val" id="ins-amount">—</span></div>
            <div class="inspect-cell"><span class="inspect-key">Cidade</span><span class="inspect-val" id="ins-city">—</span></div>
            <div class="inspect-cell"><span class="inspect-key">Identificador (TxID)</span><span class="inspect-val is-mono" id="ins-txid">—</span></div>
          </div>
        </div>
      </div>

      <div class="methods">
        <article class="method">
          <div class="method-head">
            <svg class="method-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM20 14v3h-3M14 20h6"/></svg>
            <h2>Pix</h2>
          </div>
          <p>No link da cobrança, escaneie o QR Code ou copie o código Pix com um toque para pagar direto no app do seu banco.</p>
        </article>
        <article class="method">
          <div class="method-head">
            <svg class="method-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2.5"/><line x1="2" y1="10" x2="22" y2="10"/></svg>
            <h2>InfinitePay</h2>
          </div>
          <p>Quando disponível na cobrança, você também pode finalizar pelo checkout seguro da InfinitePay com cartão ou Pix.</p>
        </article>
      </div>

      <div class="safety-row">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>
        <span><strong>Não recebeu um link de cobrança?</strong> Solicite pelo atendimento oficial da Atualyze. Nenhum dado bancário é pedido nesta página; antes de pagar, confira o nome do recebedor no seu banco.</span>
      </div>
    </section>

    <footer>
      <span>Atualyze Pay · Pagamentos da Atualyze</span>
      <span>Conexão protegida · Verificação de cobrança emitida</span>
    </footer>
  </main>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>

  <script>
    ${THEME_TOGGLE_SCRIPT}
    (function() {
      var form = document.getElementById('resolver-form');
      var input = document.getElementById('charge-input');
      var pasteBtn = document.getElementById('paste-btn');
      var feedback = document.getElementById('resolver-feedback');
      var inspectBox = document.getElementById('pix-inspect');
      var clearBtn = document.getElementById('inspect-clear');
      var toast = document.getElementById('toast');
      var toastTimer;

      function showToast(msg) {
        if (!toast) return;
        toast.textContent = msg;
        toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function() { toast.classList.remove('show'); }, 2200);
      }

      function setFeedback(text, kind) {
        feedback.textContent = text || '';
        feedback.className = 'resolver-feedback' + (text ? (kind === 'error' ? ' is-error' : ' is-info') : '');
      }

      function readTlv(str, start) {
        if (start + 4 > str.length) return null;
        var id = str.slice(start, start + 2);
        var len = Number(str.slice(start + 2, start + 4));
        if (!id || !Number.isFinite(len) || len < 0) return null;
        var vStart = start + 4;
        if (vStart + len > str.length) return null;
        return { id: id, value: str.slice(vStart, vStart + len), next: vStart + len };
      }

      function parsePixPayload(code) {
        var out = { merchant: '', city: '', amount: '', txid: '' };
        var cursor = 0;
        while (cursor + 4 <= code.length) {
          var item = readTlv(code, cursor);
          if (!item) break;
          if (item.id === '54') out.amount = item.value;
          else if (item.id === '59') out.merchant = item.value;
          else if (item.id === '60') out.city = item.value;
          else if (item.id === '62') {
            var sub = 0;
            while (sub + 4 <= item.value.length) {
              var sItem = readTlv(item.value, sub);
              if (!sItem) break;
              if (sItem.id === '05') out.txid = sItem.value;
              sub = sItem.next;
            }
          }
          cursor = item.next;
        }
        return out;
      }

      function hideInspect() {
        inspectBox.classList.remove('is-visible');
      }

      function showPixInspect(code) {
        var parsed = parsePixPayload(code);
        var amountNum = Number(parsed.amount);
        document.getElementById('ins-merchant').textContent = parsed.merchant || 'Não informado';
        document.getElementById('ins-amount').textContent = Number.isFinite(amountNum) && amountNum > 0
          ? 'R$ ' + amountNum.toFixed(2).replace('.', ',')
          : 'Valor livre';
        document.getElementById('ins-city').textContent = parsed.city || 'Não informada';
        document.getElementById('ins-txid').textContent = parsed.txid || '—';
        inspectBox.classList.add('is-visible');
        setFeedback('Código Pix reconhecido localmente. Para pagar, cole este código no aplicativo do seu banco e confirme o recebedor.', 'info');
      }

      function resolveTarget(raw) {
        var value = String(raw || '').trim();
        if (!value) {
          hideInspect();
          setFeedback('Cole um link de cobrança, código curto ou código Pix para continuar.', 'error');
          return;
        }

        // 1. Código Pix EMV (000201...) — leitura inteligente 100% local
        if (value.indexOf('000201') === 0 && value.length >= 24 && value.length <= 512) {
          showPixInspect(value);
          return;
        }

        hideInspect();

        // 2. Código curto de 16 caracteres (/p/:code)
        if (/^[A-Za-z0-9_-]{16}$/.test(value)) {
          window.location.assign('/p/' + encodeURIComponent(value));
          return;
        }

        // 3. Caminho relativo seguro (/p/... ou /pix?...)
        if (/^\\/p\\/[A-Za-z0-9_-]{16}$/.test(value) || value.indexOf('/pix?') === 0) {
          window.location.assign(value);
          return;
        }

        // 4. URL completa — permite apenas o mesmo domínio do portal (evita open redirect/phishing)
        try {
          var parsed = new URL(value);
          var sameHost = parsed.host.toLowerCase() === window.location.host.toLowerCase();
          var validPath = /^\\/p\\/[A-Za-z0-9_-]{16}$/.test(parsed.pathname) || (parsed.pathname === '/pix' && parsed.searchParams.has('p'));
          if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && sameHost && validPath) {
            window.location.assign(parsed.pathname + parsed.search);
            return;
          }
          if (!sameHost) {
            setFeedback('Este link pertence a outro domínio e não foi aberto por segurança. Use apenas links oficiais deste portal.', 'error');
            return;
          }
        } catch (e) {}

        setFeedback('Formato não reconhecido. Informe o link recebido no WhatsApp, o código de 16 caracteres ou um código Pix válido.', 'error');
      }

      form.addEventListener('submit', function(e) {
        e.preventDefault();
        resolveTarget(input.value);
      });

      input.addEventListener('input', function() {
        var v = input.value.trim();
        if (!v) {
          hideInspect();
          setFeedback('', '');
        } else if (v.indexOf('000201') === 0 && v.length >= 40) {
          showPixInspect(v);
        }
      });

      clearBtn.addEventListener('click', function() {
        input.value = '';
        hideInspect();
        setFeedback('', '');
        input.focus();
      });

      pasteBtn.addEventListener('click', async function() {
        try {
          if (navigator.clipboard && navigator.clipboard.readText) {
            var clip = await navigator.clipboard.readText();
            if (clip) {
              input.value = clip.trim();
              resolveTarget(input.value);
              return;
            }
          }
          input.focus();
          showToast('Use Ctrl+V ou toque para colar');
        } catch (e) {
          input.focus();
          showToast('Toque no campo para colar o código');
        }
      });
    })();
  </script>
</body>
</html>`;

  res.writeHead(200, PAY_SECURITY_HEADERS);
  return res.end(html);
}
