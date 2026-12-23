# Conectar o banco pelo Open Finance (Meu Pluggy)

O app continua guardando tudo no seu aparelho. A sincronização usa uma função pequena
na nuvem (`api/pluggy-sync.js`) que guarda as chaves da Pluggy em variáveis de ambiente,
porque elas nunca podem ficar no navegador nem no código.

## 1. Preparar a Pluggy (grátis, uma vez só)

1. Entre em <https://meu.pluggy.ai>, crie a conta e conecte seus bancos (ex.: Nubank e Mercado Pago).
   A autorização é feita no app do próprio banco, pelo Open Finance. A Pluggy não recebe sua senha.
2. Entre em <https://dashboard.pluggy.ai> e crie uma conta.
3. No dashboard, ligue o conector **MeuPluggy** e crie uma **aplicação de desenvolvimento**.
   Anote o `client_id` e o `client_secret`. Não envie esses valores para ninguém, nem cole no código.

Não precisa mais autorizar cada banco na aplicação Demo nem copiar item ids: isso agora é feito
pelo botão **+ Conectar banco** dentro do app.

## 2. Publicar na Vercel (plano grátis)

1. Em <https://vercel.com>, importe este repositório (Add New → Project).
2. Em **Settings → Environment Variables**, crie:

| Variável | Valor |
|---|---|
| `PLUGGY_CLIENT_ID` | client_id do passo 1.3 |
| `PLUGGY_CLIENT_SECRET` | client_secret do passo 1.3 |
| `SYNC_TOKEN` | uma senha longa e aleatória (16+ caracteres), só sua |
| `PLUGGY_ITEM_IDS` | (opcional) item ids conectados do jeito antigo, separados por vírgula |
| `ALLOWED_ORIGIN` | só se o app ficar em outro endereço, ex.: `https://seuusuario.github.io` |

3. Faça o deploy de novo (Redeploy) para as variáveis valerem.

## 3. Conectar os bancos no app

1. Abra o endereço da Vercel e vá em **Ajustes → 🏦 Bancos (Open Finance)**.
2. Em **Configuração da sincronização**, digite a `SYNC_TOKEN` (o endereço pode ficar vazio se o
   app está na Vercel).
3. Toque em **+ Conectar banco**. Abre a janela oficial da Pluggy: escolha **MeuPluggy**, faça login
   e autorize o banco. Repita para cada banco (Nubank, Mercado Pago, …). No uso pessoal do Meu Pluggy
   o limite é de 5 conexões.
4. Ao terminar, o app sincroniza sozinho. Depois, use **🔄** no topo para sincronizar de novo.

Se um banco aparecer como **Precisa reconectar**, toque em **Reconectar**. Para tirar um banco do
app, toque em **✕** (os lançamentos já importados continuam; para cortar o acesso, revogue no Meu
Pluggy ou no app do banco).

Se a janela da Pluggy disser que não pode ser usada neste site, abra em dashboard.pluggy.ai a área
**Allowed Connect domains** da aplicação e adicione o endereço do app (ex.: `https://seu-projeto.vercel.app`).

Também dá para adicionar um banco colando o **id da conexão (item id)** em Configuração da sincronização.

### Como a importação funciona

- Entram só lançamentos do ano selecionado. Sincronizar de novo não duplica nada.
- No Open Finance, o saldo do cartão é o limite usado (soma todas as faturas e parcelas futuras). O app
  usa as faturas do banco para separar por mês e desconta só o que está em aberto agora. O dia de
  fechamento não vem do banco: é estimado e pode ser corrigido em Ajustes → Cartões.
- Transferências entre suas próprias contas e pagamento de fatura são ignorados, para não
  contar o mesmo gasto duas vezes (a compra já entra pelo cartão).
- Aplicações e resgates (CDB, caixinha, Tesouro) entram como Aporte e Resgate.
- As categorias são um palpite a partir da categoria da Pluggy: confira e edite se precisar.
- Se você excluir um lançamento importado, ele não volta na próxima sincronização.
- **Remover lançamentos do banco** apaga só o que veio do banco; o que você digitou fica.

## Segurança

- Chaves só em variáveis de ambiente na Vercel. Nunca faça commit de um arquivo `.env`.
- A função recusa qualquer pedido sem a `SYNC_TOKEN`. Se ela vazar, troque na Vercel e no app.
- Você pode revogar o acesso a qualquer momento no app do banco ou no Meu Pluggy.
