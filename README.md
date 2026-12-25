# Sonnet Projects

Fluxo: cliente conversa → IA resume o pedido → cobra R$100 via Pix (Mercado Pago) → após confirmação, gera o app/jogo e libera o download.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export MP_ACCESS_TOKEN=APP_USR-...   # opcional; sem ele roda em modo teste (botão "Simular pagamento")
node server.js   # http://localhost:3000
```

## Pix direto na chave (sem Mercado Pago)
Sem `MP_ACCESS_TOKEN`, usa `PIX_KEY` e gera o "copia e cola" de R$100. Não há confirmação automática: defina `ADMIN_TOKEN`, confira o recebimento no banco e libere:
- `GET /api/admin/orders?token=ADMIN_TOKEN` lista pedidos
- `GET /api/admin/confirm?token=ADMIN_TOKEN&sid=ID` confirma e dispara a criação

Variáveis: `MODEL` (padrão `claude-sonnet-4-5`), `PORT`. Projetos gerados ficam em `projects/`.
O download só é liberado depois que o pagamento é aprovado pela API do Mercado Pago.
