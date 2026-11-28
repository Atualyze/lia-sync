# Release Notes — Lia Sync 3.9.0

## Resumo
A versão **3.9.0** consolida as melhorias de interface e usabilidade desenvolvidas no **Google AI Studio** (`public/`), junto com o fluxo contextual de custos/preços e síntese natural de Agenda na Lia.

## Principais Entregas
- **Interface & Painel (`public/index.html`, `public/app.js`, `public/styles.css`, `public/conectar.html`):** refinamentos visuais e funcionais sincronizados do Google AI Studio.
- **Fluxo Contextual de Custos & Agenda (`src/flow/client.mjs`, `src/flow/owner.mjs`):** dúvidas de custos passam por reparo contextual via IA antes de qualquer escalonamento humano, e retornos de Agenda no Copiloto passam por síntese natural preservando a trava de `event.id`.
- **Compatibilidade AI Studio & Runtime (`src/dashboard.mjs`, `src/http/*`, `src/ai/*`, `src/tools/*`):** detecção segura do preview `ais-dev-*.run.app` e ajustes de runtime.
