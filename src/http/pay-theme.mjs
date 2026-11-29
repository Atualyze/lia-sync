// Design system compartilhado do Atualyze Pay (https://pay.atualyze.com.br)
// Paleta oficial extraída da logo Atualyze / Lia Sync + visual Apple minimalista

export const PAY_SECURITY_HEADERS = Object.freeze({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': [
    "default-src 'none'",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src data:",
    "script-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
});

export const PAY_FONT_LINKS = `<link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet" />`;

// Marca geométrica oficial Atualyze / Lia Sync em SVG vetorial (azul petróleo, esmeralda e grafite)
export const ATUALYZE_MARK_SVG = `<svg class="brand-svg" width="28" height="28" viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <path d="M31.6 7.5c.8-1.3 2.7-1.3 3.5 0l13.8 22.8c.5.8-.1 1.9-1.1 1.9h-5.6c-.7 0-1.3-.4-1.7-1L33.4 19.6l-8.1 12.1c-.4.6-1 1-1.7 1h-5.4c-1 0-1.6-1.1-1-1.9L31.6 7.5Z" fill="#325563"/>
  <path d="M29.4 27.6c.8-1.2 2.6-1.2 3.4 0l6.4 9.9c.6.9-.1 2.1-1.2 2.1h-4.1c-.7 0-1.3-.3-1.7-.9l-2.9-4.5-10.9 17.8c-.4.6-1 1-1.7 1H10.5c-1 0-1.6-1.1-1-1.9l19.9-23.5Z" fill="#4E8C6E"/>
  <path d="M46.5 34.4c.8-1.3 2.7-1.3 3.5 0l8.5 14.3c.5.9-.1 2-1.1 2H37.8c-1.1 0-1.7-1.2-1.1-2.1l3.6-5.5c.4-.6 1-.9 1.7-.9h4.6l-3.4-5.7c-.4-.7-.4-1.5 0-2.1h3.3Z" fill="#4E4E53"/>
</svg>`;

export const THEME_INIT_SCRIPT = `<script>try{var t=localStorage.getItem('atualyze_pay_theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}</script>`;

export const THEME_TOGGLE_BUTTON = `<button type="button" class="theme-btn" id="theme-toggle" aria-label="Alternar tema claro ou escuro" title="Alternar tema">
  <svg class="ico-sun" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
  <svg class="ico-moon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
</button>`;

export const THEME_TOGGLE_SCRIPT = `
  (function() {
    var btn = document.getElementById('theme-toggle');
    if (!btn) return;
    function currentTheme() {
      var explicit = document.documentElement.getAttribute('data-theme');
      if (explicit === 'light' || explicit === 'dark') return explicit;
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    function syncMeta(mode) {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', mode === 'light' ? '#F4F6F7' : '#151515');
    }
    syncMeta(currentTheme());
    btn.addEventListener('click', function() {
      var next = currentTheme() === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('atualyze_pay_theme', next); } catch (e) {}
      syncMeta(next);
    });
  })();
`;

export const PAY_BASE_CSS = `
  :root {
    color-scheme: dark;
    --bg: #151515;
    --surface: #1b1c1f;
    --surface-elevated: #222428;
    --surface-subtle: #18191c;
    --ink: #f3f5f6;
    --ink-secondary: #a5acb3;
    --ink-muted: #747c84;
    --hairline: rgba(255, 255, 255, 0.085);
    --hairline-strong: rgba(255, 255, 255, 0.15);
    --petrol: #325563;
    --petrol-hover: #3e6878;
    --petrol-soft: rgba(50, 85, 99, 0.22);
    --emerald: #4e8c6e;
    --emerald-hover: #3f785d;
    --emerald-soft: rgba(78, 140, 110, 0.16);
    --mint: #70b393;
    --danger: #df5650;
    --danger-soft: rgba(223, 86, 80, 0.14);
    --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.32), 0 18px 42px rgba(0, 0, 0, 0.26);
    --radius-lg: 18px;
    --radius-md: 12px;
    --radius-sm: 9px;
    --font-sans: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
    --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    --ease: cubic-bezier(0.16, 1, 0.3, 1);
  }

  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) {
      color-scheme: light;
      --bg: #f4f6f7;
      --surface: #ffffff;
      --surface-elevated: #ffffff;
      --surface-subtle: #f8fafb;
      --ink: #182024;
      --ink-secondary: #424e54;
      --ink-muted: #69767d;
      --hairline: #dfe5e9;
      --hairline-strong: #c9d3d9;
      --petrol: #325563;
      --petrol-hover: #25404b;
      --petrol-soft: #eaf1f4;
      --emerald: #3b7258;
      --emerald-hover: #2f5e48;
      --emerald-soft: #e9f3ee;
      --mint: #3b7258;
      --danger: #c63c37;
      --danger-soft: #fdeceb;
      --shadow-card: 0 1px 2px rgba(24, 32, 36, 0.04), 0 14px 36px rgba(24, 32, 36, 0.06);
    }
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --bg: #f4f6f7;
    --surface: #ffffff;
    --surface-elevated: #ffffff;
    --surface-subtle: #f8fafb;
    --ink: #182024;
    --ink-secondary: #424e54;
    --ink-muted: #69767d;
    --hairline: #dfe5e9;
    --hairline-strong: #c9d3d9;
    --petrol: #325563;
    --petrol-hover: #25404b;
    --petrol-soft: #eaf1f4;
    --emerald: #3b7258;
    --emerald-hover: #2f5e48;
    --emerald-soft: #e9f3ee;
    --mint: #3b7258;
    --danger: #c63c37;
    --danger-soft: #fdeceb;
    --shadow-card: 0 1px 2px rgba(24, 32, 36, 0.04), 0 14px 36px rgba(24, 32, 36, 0.06);
  }

  *, *::before, *::after { box-sizing: border-box; }

  html, body {
    margin: 0;
    min-height: 100dvh;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }

  .topbar {
    width: min(980px, 100%);
    margin: 0 auto;
    padding: 20px clamp(16px, 4vw, 28px);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }

  .brand-link {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    text-decoration: none;
    color: var(--ink);
    white-space: nowrap;
    flex-shrink: 0;
  }

  .brand-wordmark {
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
  }

  .topbar-meta {
    font-size: 12.5px;
    color: var(--ink-muted);
    white-space: nowrap;
  }

  .theme-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    border: 1px solid var(--hairline);
    background: var(--surface);
    color: var(--ink-secondary);
    cursor: pointer;
    transition: background 150ms var(--ease), color 150ms var(--ease), border-color 150ms var(--ease), transform 150ms var(--ease);
    flex-shrink: 0;
  }

  .theme-btn:hover {
    color: var(--ink);
    border-color: var(--hairline-strong);
  }

  .theme-btn:active { transform: scale(0.96); }

  .theme-btn:focus-visible,
  button:focus-visible,
  a:focus-visible,
  input:focus-visible,
  summary:focus-visible {
    outline: 2px solid var(--emerald);
    outline-offset: 2px;
  }

  .ico-moon { display: none; }
  :root[data-theme="light"] .ico-sun { display: none; }
  :root[data-theme="light"] .ico-moon { display: block; }
  @media (prefers-color-scheme: light) {
    :root:not([data-theme="dark"]) .ico-sun { display: none; }
    :root:not([data-theme="dark"]) .ico-moon { display: block; }
  }

  .toast {
    position: fixed;
    left: 50%;
    bottom: 24px;
    transform: translate(-50%, 14px);
    opacity: 0;
    pointer-events: none;
    padding: 10px 16px;
    border-radius: 12px;
    background: var(--surface-elevated);
    color: var(--ink);
    border: 1px solid var(--hairline-strong);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    font-size: 13px;
    font-weight: 600;
    transition: opacity 180ms var(--ease), transform 180ms var(--ease);
    z-index: 40;
    white-space: nowrap;
  }

  .toast.show {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      transition-duration: 0.01ms !important;
    }
  }
`;

export function renderPayStatusPage(res, { statusCode = 404, title = 'Link Pix indisponível', message = 'Este link não existe ou não está mais disponível. Solicite uma nova cobrança pelo WhatsApp.' } = {}) {
  const esc = (v = '') => String(v).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#151515" />
  <title>${esc(title)} · Atualyze Pay</title>
  ${PAY_FONT_LINKS}
  ${THEME_INIT_SCRIPT}
  <style>
    ${PAY_BASE_CSS}
    .status-wrap {
      min-height: calc(100dvh - 88px);
      display: grid;
      place-items: center;
      padding: 24px clamp(16px, 4vw, 28px) 56px;
    }
    .status-card {
      width: min(440px, 100%);
      padding: 30px 28px;
      border-radius: var(--radius-lg);
      background: var(--surface);
      border: 1px solid var(--hairline);
      box-shadow: var(--shadow-card);
      text-align: center;
    }
    .status-icon {
      width: 44px;
      height: 44px;
      margin: 0 auto 16px;
      border-radius: 12px;
      display: grid;
      place-items: center;
      background: var(--petrol-soft);
      color: var(--ink);
    }
    h1 {
      margin: 0 0 10px;
      font-size: 21px;
      font-weight: 700;
      letter-spacing: -0.025em;
      text-wrap: balance;
    }
    p {
      margin: 0 0 22px;
      font-size: 14px;
      line-height: 1.6;
      color: var(--ink-secondary);
    }
    .back-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 42px;
      padding: 0 18px;
      border-radius: var(--radius-md);
      background: var(--petrol);
      color: #ffffff;
      text-decoration: none;
      font-size: 13.5px;
      font-weight: 600;
      transition: background 150ms var(--ease), transform 150ms var(--ease);
    }
    .back-link:hover { background: var(--petrol-hover); }
    .back-link:active { transform: scale(0.98); }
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
  <main class="status-wrap">
    <section class="status-card" aria-labelledby="status-title">
      <div class="status-icon" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      </div>
      <h1 id="status-title">${esc(title)}</h1>
      <p>${esc(message)}</p>
      <a class="back-link" href="/">Voltar ao Atualyze Pay</a>
    </section>
  </main>
  <script>${THEME_TOGGLE_SCRIPT}</script>
</body>
</html>`;
  res.writeHead(statusCode, PAY_SECURITY_HEADERS);
  return res.end(html);
}
