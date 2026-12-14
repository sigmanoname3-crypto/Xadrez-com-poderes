# Xadrez com Poderes

## Colocar no ar (Render, plano grátis)

1. Extraia o zip.
2. Crie uma conta em https://github.com e um repositório novo (ex.: `xadrez`).
3. No repositório, toque em **Add file → Upload files**, envie **todos os arquivos** e confirme em **Commit changes**.
4. Crie uma conta em https://render.com (dá para entrar com o GitHub).
5. No Render: **New → Web Service** e escolha o repositório `xadrez`.
6. Preencha:
   - **Language / Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
7. Toque em **Deploy**. Quando terminar, o link do jogo aparece no topo (algo como `https://xadrez-xxxx.onrender.com`).

## Jogar

1. Abra o link e toque em **Criar sala**.
2. Mande o link da sala (ou o código de 5 letras) para o seu amigo.
3. Quem cria joga de brancas. Na revanche as cores trocam.

## Poderes

- **Galick Gun (rei):** toque no rei, toque em Galick Gun, mire e toque em DISPARAR. Gasta a vez.
  Destrói as peças inimigas numa área 5×5. Não acerta o rei inimigo nem as suas peças.
- **Escudo Mugen (peão):** toque no peão, toque em Escudo Mugen e ande. Quem atacar o peão é destruído.
  Bloqueia 1 ataque: ninguém morre e quem atacou fica onde estava (e perde a vez).
  Depois de bloquear, volta em 27 segundos. Também segura o Galick Gun.
- **Reviver (rainha):** quando a sua rainha morre, o botão REVIVER RAINHA aparece por 5 segundos.
  Ela volta na casa inicial (ou na livre mais próxima) com aura branca. Gasta a vez. Uma vez por partida.

A quantidade de tiros e a jogada em que o tiro libera são escolhidos ao criar a sala.

## Bom saber

- No plano grátis o site dorme depois de 15 minutos sem uso. O primeiro acesso depois disso demora cerca de 1 minuto.
- As salas ficam na memória do servidor. Se o Render reiniciar o site, as partidas em andamento se perdem.

## Testar no computador

`npm start` e abra http://localhost:3000 (precisa do Node 18 ou mais novo). `npm test` confere as regras.

## Mudar coisas

- Regras e poderes: `game.js`
- Cores e visual: `style.css`
- Efeitos e botões: `client.js`
