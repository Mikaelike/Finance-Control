# Conectar o banco pelo Open Finance (Meu Pluggy)

O app continua guardando tudo no seu aparelho. A sincronização usa uma função pequena
na nuvem (`api/pluggy-sync.js`) que guarda as chaves da Pluggy em variáveis de ambiente,
porque elas nunca podem ficar no navegador nem no código.

## 1. Conectar o banco no Meu Pluggy (grátis)

1. Entre em <https://meu.pluggy.ai>, crie a conta e conecte seu banco. A autorização é feita
   no app do próprio banco, pelo Open Finance. A Pluggy não recebe sua senha.
2. Entre em <https://dashboard.pluggy.ai> e crie uma conta (começa com 15 dias de teste; pelo
   [guia oficial](https://github.com/pluggyai/meu-pluggy) o acesso aos seus dados continua depois).
3. No dashboard, adicione o conector **MeuPluggy** e crie uma **aplicação de desenvolvimento**.
   Anote o `client_id` e o `client_secret`. Não envie esses valores para ninguém, nem cole no código.
4. Abra a aplicação **Demo** do dashboard e autorize o MeuPluggy, uma vez para cada banco.
5. Anote o **id da conexão (item id)** de cada banco, que aparece no dashboard depois de conectar.

## 2. Publicar a função na Vercel (plano grátis)

1. Em <https://vercel.com>, importe este repositório (Add New → Project).
2. Em **Settings → Environment Variables**, crie:

| Variável | Valor |
|---|---|
| `PLUGGY_CLIENT_ID` | client_id do passo 1.3 |
| `PLUGGY_CLIENT_SECRET` | client_secret do passo 1.3 |
| `PLUGGY_ITEM_IDS` | item id de cada banco, separados por vírgula |
| `SYNC_TOKEN` | uma senha longa e aleatória (16+ caracteres), só sua |
| `ALLOWED_ORIGIN` | só se o app ficar em outro endereço, ex.: `https://seuusuario.github.io` |

3. Faça o deploy de novo para as variáveis valerem.

Se o app também ficar na Vercel, o endereço da função é `/api/pluggy-sync` e você pode
deixar o campo em branco no app. Se o app ficar no GitHub Pages, use o endereço completo,
ex.: `https://seu-projeto.vercel.app/api/pluggy-sync`, e preencha `ALLOWED_ORIGIN`.

## 3. Sincronizar no app

Abra **🏦 Conectar banco (Open Finance)**, informe o endereço e a `SYNC_TOKEN` e toque em
**Sincronizar banco**.

- Entram só lançamentos do ano selecionado. Sincronizar de novo não duplica nada.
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
