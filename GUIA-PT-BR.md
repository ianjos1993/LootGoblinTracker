# LootGoblin Tracker — guia de instalação, uso e solução de problemas

Este guia explica como iniciar o tracker, conectá-lo ao VODKA ou ao LARPCity, acompanhar o progresso e resolver os problemas mais comuns.

## 1. O que o tracker faz

O LootGoblin Tracker combina um mapa interativo com checklist de colecionáveis, atividades e outros objetivos. Com o plugin instalado, também pode mostrar a posição do jogador e detectar alguns itens e progressos automaticamente. O que não pode ser detectado com segurança precisa ser marcado manualmente.

## 2. Baixar e instalar

1. Baixe o pacote portátil na página **Releases** do projeto de onde você recebeu o tracker. Para usar a tradução deste fork, o pacote precisa ter sido criado a partir da branch [`translation/pt-BR`](https://github.com/ianjos1993/LootGoblinTracker/tree/translation/pt-BR); o código-fonte dessa branch, por si só, não é um instalador.
2. Extraia **todo o conteúdo do ZIP** para uma pasta. Não execute `LootGoblinTracker.exe` de dentro do ZIP.
3. Abra `LootGoblinTracker.exe`. O painel deve abrir no navegador em `http://127.0.0.1:8080/`, e o ícone do tracker fica na área de notificação do Windows.
4. Para a interface em português, escolha **PT-BR** no seletor de idioma.

> Os pacotes publicados pelo projeto original podem não incluir a tradução PT-BR deste fork. Confira se o seletor **PT-BR** aparece no painel antes de seguir este guia.

## 3. Configurar a conexão com o jogo

Faça esta configuração no mesmo computador em que o jogo será executado:

1. No painel, abra **Configurações** (`⚙`).
2. Em **Modo de execução**, selecione o runtime que você usa: **VODKA** ou **LARPCity**.
3. Escolha a pasta correta:
   - **VODKA:** a pasta que contém `vodka.exe` e `mods`.
   - **LARPCity:** a pasta `Larp` ou `Larp\bin` que contém os arquivos do runtime.
4. Selecione a pasta de saves, se quiser sincronizar progresso salvo. O local varia conforme o runtime; o painel pode detectar a pasta `7952987A` automaticamente.
5. Clique em **Salvar caminhos** e depois em **Instalar plugin no VODKA** ou **Instalar plugin no LARPCity**.
6. Deixe o tracker aberto e inicie o jogo pelo runtime que você configurou. Depois de entrar no mundo, confira se o estado do jogo aparece como conectado e se as coordenadas do jogador mudam.

O plugin envia telemetria ao tracker localmente. A telemetria usa UDP na porta `8766`; o painel usa `8080` e a comunicação em tempo real usa WebSocket na `8765`.

## 4. Usar o mapa e o checklist

- Alterne entre **Dividido**, **Mapa** e **Checklist** para escolher o painel que quer ver.
- Use a busca e os filtros rápidos, como **Somente 100%**, **Armas**, **Roubos**, **Manobras** e **Colecionáveis**.
- Abra uma categoria na barra lateral para mostrar ou ocultar os marcadores daquela categoria.
- Clique em um marcador para ver nome, descrição, coordenadas e altitude. Use **Marcar como encontrado** para atualizar manualmente o checklist.
- Use **Seguir jogador** para centralizar o mapa na posição recebida do jogo. **Rastro** mostra o caminho percorrido; **Rota** permite planejar paradas no mapa.
- No cartão de um marcador, **Ponto de GPS** tenta definir o destino no jogo. Essa função requer telemetria ao vivo; sem ela, o ponto pode ser salvo apenas no painel.
- **Dia/Noite** muda o estilo do mapa. Os botões de zoom e a roda do mouse ajustam a escala.

## 5. Perfis, saves e cópias de segurança

- O seletor **Perfil** mantém listas de progresso separadas. Use **+ Novo** para criar um perfil para outra jornada ou save.
- Ative **Sincronizar com o jogo** para carregar o progresso reconhecido pelo tracker no perfil selecionado.
- Para saves criptografados, abra a configuração do tracker no PC do jogo e use **Conectar importação do save**. Confirme o download dos dados verificados quando solicitado. Os saves permanecem no computador.
- A leitura do save ocorre ao iniciar e periodicamente; depois de concluir algo no jogo, espere o autosave antes de esperar a atualização do progresso.
- Use **Exportar JSON** para guardar uma cópia do progresso e das configurações. **Importar JSON** restaura esses dados.
- **Limpar marcações manuais** remove as alterações manuais do perfil, mas mantém o progresso detectado pelo jogo e pelos saves. Exporte um JSON antes de reorganizar perfis ou limpar marcações.

## 6. Solução de problemas

| Problema | O que fazer |
|---|---|
| A janela diz que o backend encerrou ao iniciar ou que uma porta está ocupada | Feche outra instância do LootGoblin Tracker e programas que possam estar usando `8080`, `8765` ou `8766`; tente abrir o tracker novamente. Se continuar, abra **Configurações → Executar diagnóstico** e guarde o relatório. |
| O tracker abre, mas aparece **Desconectado** | Aguarde alguns segundos. Se não conectar, feche e reabra o tracker. Verifique se o antivírus ou firewall não bloqueou o executável local e se o processo do tracker continua ativo. |
| O jogo aparece inativo ou a posição não se move | Confirme o runtime e a pasta configurados, clique novamente em **Instalar plugin**, inicie o jogo pelo VODKA/LARPCity e entre no mundo. O plugin precisa estar instalado no runtime escolhido e o tracker precisa continuar aberto. |
| O mapa fica sem o fundo ou não carrega os dados | Confirme que o tracker está conectado à internet e use **Configurações → Atualizar dados do mapa**. Depois atualize a página com `Ctrl+F5`. Isso força a recarga da página, mas não substitui a conexão do servidor. |
| O progresso aparece como 0% ou não acompanha o jogo | Confira se selecionou o perfil correto e se **Sincronizar com o jogo** está ativo. Reinstale o plugin pelo painel, entre no mundo e aguarde o próximo autosave. Alguns itens e variantes precisam de marcação manual. |
| A posição do jogador não coincide com a posição no mapa | Use **Calibração em 3 pontos**: escolha três pontos bem afastados, estando em cada um deles no jogo, e clique nos pontos correspondentes do mapa. Revise e salve a calibração. |
| O ponto de GPS aparece no painel, mas não no jogo | Verifique se o estado do jogo está conectado e se o plugin está instalado no runtime em uso. Uma mensagem indicando que não há telemetria ao vivo significa que o tracker só conseguiu salvar o ponto no painel. |
| Após trocar de perfil, as marcações parecem diferentes | Cada perfil tem seu próprio progresso. Selecione o perfil desejado e só então ative **Sincronizar com o jogo**. Trocar o perfil não troca o save aberto no jogo. |
| A instalação ou atualização do plugin falha | Feche o jogo, confirme a pasta do runtime e tente instalar novamente. Se falhar de novo, execute o diagnóstico em **Configurações** e use o relatório para investigar; não apague arquivos do runtime manualmente. |
| O painel está em inglês | Selecione **PT-BR** no topo. Se algum texto continuar antigo após uma atualização, use `Ctrl+F5`. |

## 7. Relatar um problema

Ao pedir ajuda, inclua:

1. Qual runtime está usando (VODKA ou LARPCity) e a versão do tracker.
2. O que você fez antes do erro e o texto exato da mensagem.
3. O relatório de **Configurações → Executar diagnóstico**.
4. Uma captura do painel ou do erro, se ajudar a mostrar o problema.

Não envie seus arquivos de save; o relatório de diagnóstico normalmente é suficiente para começar.

## Links

- [Código do fork com tradução PT-BR](https://github.com/ianjos1993/LootGoblinTracker/tree/translation/pt-BR)
- [Releases do projeto original](https://github.com/Matotoru/LootGoblinTracker/releases)
- [Projeto Save Garage](https://github.com/NotHGM/save-garage)
