# Umi — runbook do piloto

## Ambientes

- `development`: D1 local e credenciais de sandbox.
- `staging`: recursos Cloudflare e provedores sandbox separados.
- `production`: recursos e secrets exclusivos; nenhum segredo compartilhado com staging.

Migrações são aplicadas manualmente antes do deploy. Nunca executar migração no runtime.

## Checklist de publicação

1. `npm ci`
2. `npm run lint`
3. `npm run typecheck`
4. `npm test`
5. `npm run db:migrate:staging`
6. `npm run deploy:staging`
7. Smoke de login, upload, teste, conexão WhatsApp, inbound, handoff, checkout e cancelamento.
8. Restaurar um snapshot D1 em staging e comparar contagens/constraints.
9. Aplicar migração de produção.
10. Publicar produção e repetir smoke sem dados de cliente.

## Webhooks e fila

- Meta inválida: confirmar `X-Hub-Signature-256`, secret do ambiente e raw body; não enfileirar.
- Baileys: acompanhar `baileys_bridge_started`, conexão, reconexão e `baileys_event_delivery_failed`; nunca registrar QR, telefone ou auth state.
- Auth Baileys: objetos ficam em `baileys-auth/{connectionId}/...`, cifrados por `BAILEYS_AUTH_ENCRYPTION_KEY`; perda ou troca da chave exige reconectar os números.
- Asaas inválido: confirmar `asaas-access-token`; redirect nunca corrige entitlement.
- Duplicata: consultar `webhook_events` e IDs do provedor; nunca apagar a linha para “tentar de novo”.
- `send_unknown`: não reenviar automaticamente. Pausar a conversa, conferir no WhatsApp e decidir manualmente.
- DLQ: preservar evento mínimo, consultar estado atual no provedor e corrigir de forma idempotente. Nunca copiar payload bruto para tickets.

O cron reconcilia checkout ambíguo, reenfileira evento preso com limite, aplica retenção e limpa contas cujo período de exportação terminou.

## Smoke local de lead pronto

Use apenas dados sintéticos e os stubs locais do harness antes de publicar uma mudança no fluxo:

1. Entregue uma primeira mensagem de descoberta e confirme que a Umi responde uma pergunta ou recomendação útil.
2. Envie uma segunda mensagem afirmando explicitamente que quer avançar, depois execute `npm run build && node --import ./tests/register-cloudflare.mjs --test tests/qualification-flow.test.mjs`.
3. Confira no D1: `lead_records.stage='ready'`, `conversations.mode='human'` e `handoff_reason='purchase_ready'`.
4. Confira o texto enviado exatamente: **“Perfeito! Vou chamar uma pessoa da equipe para continuar com você.”**. A inbox deve sinalizar positivamente que o cliente quer avançar, mantendo a equipe como responsável.
5. Reentregue a mesma chave de evento: deve haver ACK, sem segundo envio, nova chamada de modelo ou novo registro de handoff.
6. Para `send_unknown`, não faça retry automático; confira o WhatsApp e decida manualmente. Um “sim” ambíguo, como “sim, quero saber mais”, permanece em qualificação e não promove `ready`.

`purchase_ready` registra interesse confirmado e handoff, não uma venda, pedido ou pagamento concluído. Carrinho, pedido, pagamento do cliente final, agenda e CRM continuam fora do piloto.

## Incidente P1

Exemplos: vazamento entre workspaces, cobrança ou mensagem duplicada, segredo exposto, envio indevido em massa.

1. Pausar o bot ou Worker afetado e bloquear novas automações.
2. Preservar IDs, timestamps, deploy e auditoria sem copiar conteúdo pessoal desnecessário.
3. Rotacionar as chaves afetadas e revogar sessões quando aplicável.
4. Identificar workspaces e provedores atingidos.
5. Informar clientes afetados em até 24 horas, com fatos confirmados e mitigação.
6. Acionar jurídico/DPO para avaliar ANPD e titulares no prazo aplicável.
7. Só reativar após teste de não regressão e revisão por outra pessoa.

## Restauração D1

- Executar primeiro em staging com o procedimento oficial de Time Travel.
- Registrar timestamp restaurado, banco de destino, contagens por tabela e verificação de constraints.
- Confirmar que webhooks já processados continuam deduplicados.
- Não apontar produção ao banco restaurado antes de validar sessões, billing, conexões e fila.
- Fazer ensaio trimestral e antes do primeiro cliente real.

## Exclusão e retenção

- Mensagem bruta: redigir após 24 horas.
- Lead estruturado: excluir após 12 meses.
- Cancelamento: acesso até fim do período pago e depois 30 dias em modo exportação.
- Fim da exportação: desassinar Meta ou destruir a sessão Baileys, remover auth state, arquivos/vector store e dados operacionais.
- Manter apenas chaves pseudônimas e registro de cobrança necessário à obrigação fiscal definida pelo contador.

Falha em exclusão externa bloqueia a limpeza local e gera alerta redigido; isso preserva a possibilidade de retry seguro.

## Suporte

- Essencial: resposta em até 2 dias úteis.
- Pro: 1 dia útil e revisão de lançamento.
- Escala: prioridade, alvo de 4 horas úteis.
- Horário: segunda a sexta, 9h–18h BRT.

Sem SLA financeiro no MVP. SLO interno: 99,5%.
