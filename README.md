# CS2 Ranking

Sistema Full Stack para grupos de amigos que jogam Counter-Strike 2: cadastro de jogadores,
registro de partidas, ranking automático, sorteio de times equilibrados e veto de mapas.

## Como rodar

```bash
pip install -r requirements.txt     # instala o Flask
python seed.py                      # (opcional) cria dados de exemplo: login demo / demo123
python app.py                       # sobe o servidor
```

Abra http://127.0.0.1:5000 no navegador.

## Tecnologias

| Camada    | Tecnologia                                         |
|-----------|----------------------------------------------------|
| Backend   | Python 3 + Flask (API REST em JSON)                |
| Banco     | SQLite (arquivo `data.db`, criado automaticamente) |
| Frontend  | HTML + CSS + JavaScript puro (sem frameworks)      |
| Segurança | Senhas com hash (werkzeug), sessão por cookie      |
| IA        | Código desenvolvido com o Claude (Anthropic)       |

## Funcionalidades

1. **Cadastro e login**: cada usuário tem o próprio grupo de jogadores e partidas (dados isolados).
2. **Jogadores**: adicionar e remover amigos do grupo.
3. **Partidas**: registrar mapa, placar, data e kills/mortes/assistências de cada jogador;
   histórico com filtro por mapa e por jogador; apagar partidas.
4. **Ranking**: tabela automática com vitórias, derrotas, % de vitórias, K/D e uma **nota de 0 a 100**.
5. **Sortear times**: escolhe 2 a 10 jogadores e monta dois times equilibrados pela nota.
6. **Veto de mapas**: simula o ban de mapas (melhor de 1) entre dois times e leva o mapa para o registro da partida.
7. **Temporadas**: o ranking é calculado por temporada. Ao clicar em "Nova temporada", a atual é encerrada,
   o pódio vai para o Hall da fama e a nova começa zerada (as partidas antigas continuam no histórico).
   Dá para ver temporadas anteriores ou o ranking geral, com sequência de vitórias e melhor mapa de cada jogador.

## Como funciona a nota

`nota = 50% taxa de vitórias + 50% K/D (limitado a 2.0)`.
Com poucas partidas a nota é puxada para 50 (fator `n / (n + 3)`), para um jogador novo não
ficar no topo ou no fim por sorte. A mesma nota é usada para equilibrar os times.

## Sorteio equilibrado

O backend testa todas as divisões possíveis dos jogadores em dois times (no máximo 126 para 10 jogadores),
pega as de menor diferença de nota e sorteia entre as quase empatadas, então cada clique pode dar um resultado diferente.

## API (resumo)

| Método | Rota                 | Descrição                           |
|--------|----------------------|-------------------------------------|
| POST   | `/api/register`      | Criar conta                         |
| POST   | `/api/login`         | Entrar                              |
| POST   | `/api/logout`        | Sair                                |
| GET    | `/api/players`       | Listar jogadores com estatísticas   |
| POST   | `/api/players`       | Adicionar jogador                   |
| DELETE | `/api/players/<id>`  | Remover jogador (sem partidas)      |
| GET    | `/api/matches`       | Histórico (`?map=` e `?player_id=`) |
| POST   | `/api/matches`       | Registrar partida                   |
| DELETE | `/api/matches/<id>`  | Apagar partida                      |
| GET    | `/api/ranking`       | Ranking pela nota (`?season=` id ou `all`) |
| GET    | `/api/seasons`       | Lista temporadas e pódios           |
| POST   | `/api/seasons`       | Encerra a atual e inicia uma nova   |
| POST   | `/api/balance`       | Sorteio de times equilibrados       |
| GET    | `/api/maps`          | Pool de mapas                       |

## Estrutura

```
app.py            backend: rotas, regras de negócio e banco
seed.py           dados de exemplo
static/index.html estrutura das telas
static/style.css  visual
static/app.js     lógica do frontend (chamadas à API, telas)
```

A pool de mapas fica na constante `MAPS` em `app.py`.

## Integração com o Leetify (opcional)

Mostra Aim, Positioning, Utility e rank Premier de cada jogador no ranking.

1. Crie uma chave em leetify.com (Public API Access).
2. Crie um arquivo `.env` na raiz do projeto (ele já está no `.gitignore`):
   ```
   LEETIFY_KEY=sua_chave
   ```
3. Cadastre o SteamID64 de cada jogador na aba Jogadores.

Os dados são buscados na hora e ficam só em cache de memória por até 8 horas (nunca no banco), conforme as
[diretrizes do Leetify](https://leetify.com/blog/leetify-api-developer-guidelines). Sem a chave, a coluna some.
