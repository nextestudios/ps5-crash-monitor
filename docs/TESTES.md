# Desenvolvimento e validação

## Ambiente

Use Windows com Node.js 24.11 ou superior e npm. O backend utiliza o módulo integrado `node:sqlite`. Node 24.11.1 pode emitir um aviso de recurso experimental ao carregar SQLite. O projeto também foi executado no Node 26.13.0. Os comandos usam `npm.cmd` para funcionar mesmo em um PowerShell que bloqueie scripts de perfil.

| Comando | Finalidade |
| --- | --- |
| `npm.cmd ci` | Instalar as versões do package-lock |
| `npm.cmd run build` | Compilar o servidor, verificar o TypeScript do cliente e gerar a interface em web |
| `npm.cmd start` | Abrir o servidor de produção na porta 3000, com as configurações locais |
| `npm.cmd run dev` | Compilar e iniciar somente o laboratório com simulador em 127.0.0.1, painel na porta 3100 e dados em .lab |
| `npm.cmd run dev:ui` | Abrir Vite em 127.0.0.1 na porta 5173 enquanto o laboratório está em execução |
| `npm.cmd test` | Testes de unidade e integração, com pastas temporárias e portas efêmeras |
| `npm.cmd run test:e2e` | Compilação completa e testes da interface usando Playwright |
| `npm.cmd run test:layout` | Fluxo de 65 segundos no navegador, larguras de 320 a 1.600 px e queda de conexão |
| `npm.cmd run test:window` | Teste com relógio real de 185 segundos da captura de incidente |
| `npm.cmd run test:windows` | Instalação limpa e verificação dos lançadores em diretório temporário. Requer Windows, porta 3000 livre e acesso ao npm |
| `npm.cmd run benchmark` | Três rajadas de 100 mil linhas sintéticas por TCP e busca no SQLite |

Os testes de navegador procuram o Chromium do Playwright, depois o Chrome ou o Edge do Windows. Se nenhum estiver disponível, instale o Chromium com `npx.cmd playwright install chromium`. As imagens de verificação ficam em `.checks/`. O teste de cópia usa a área de transferência do navegador.

## Separação dos ambientes

O servidor FTP de [tests/ftp-server.ts](../tests/ftp-server.ts) escuta apenas em loopback e só é ativado pelos testes. O simulador reproduz um arquivo ausente, em crescimento, completo ou removido. Os testes usam binários sintéticos. Em simulação, o backend restringe a conexão ao servidor explicitamente fornecido pelo teste.

As verificações em [ftp.test.ts](../tests/ftp.test.ts) exercitam os avisos de início e de fim, agrupamento por processo, transferência por PASV e EPSV, limites, bloqueio de outros destinos, desconexões, arquivo truncado, recuperação e downloads. [daily.test.ts](../tests/daily.test.ts) cobre troca de dia, sessões no mesmo TXT, acentuação, importações, falha de disco, reinício e retenção. O teste de navegador baixa cada tipo de anexo e o TXT diário. Para medir a coleta, o teste de carga também confere a contagem exportada.

O simulador fica em [dev/simulator.ts](../dev/simulator.ts). Ele aceita apenas loopback, consegue emitir fragmentos e rajadas e registra se recebeu algum byte da aplicação monitorada. O laboratório exibe **Simulação** e rejeita outro destino. A entrada de produção não importa módulos de `dev/` nem conhece o conteúdo de teste. Os scripts de produção não habilitam simulação por variável de ambiente, parâmetro ou botão.

Os testes de integração criam seu próprio diretório temporário e usam a implementação HTTP, WebSocket, TCP e SQLite do projeto. O teste dos lançadores verifica que uma instalação limpa fica desconectada sem IP configurado e usa `PS5_MONITOR_NO_BROWSER=1` para não abrir janelas de navegador no desktop. A página HTML é requisitada diretamente via localhost. O teste interativo usa o Chrome em modo headless.

## Cobertura

- Conexão TCP, teste de acesso, silêncio além do prazo de abertura, recusa, timeout controlado, encerramento remoto, reset, cancelamento e reconexão. O servidor de testes verifica que não recebeu comandos.
- Fragmentação de UTF-8 em todas as posições de um conjunto de bytes, NUL interno, CRLF, linhas vazias, final incompleto e blocos grandes. A rotação é conferida por comparação byte a byte.
- Regras, severidades, todos os padrões iniciais solicitados, ativação e desativação, busca RE2, busca acentuada, filtros e paginação.
- Limites inclusivos da janela, eventos relacionados, processos diferentes, marcação sem sinal explícito, preservação automática, sinais, códigos, módulos e relatório sem texto privado.
- Sessões importadas com e sem horários, recusa de arquivos inválidos, importação interrompida, reimportação dos formatos de exportação, marcação em uma linha e isolamento dos contadores.
- Retenção, proteção de incidentes, queda de conexão anterior à janela e atualização dos relatórios depois de editar os dados da sessão.
- Recuperação depois da saída de um processo sem fechar o banco ou sincronizar o último lote. Um segundo teste força o SQLite a interromper uma transação durante uma marcação manual e verifica que a recuperação mantém cada linha uma única vez.
- Terminal no Chrome, pausa, retomada, seleção, cópia, filtros, tela cheia, limpeza, restauração, escape de HTML, telemetria disponível e ausente, incidentes, Markdown, comparação de sessões, importação no celular, regras e carga de 30.012 linhas.

## Medições de referência

Os valores abaixo são locais e não garantem o mesmo desempenho em outro computador. O ensaio usou Windows, AMD Ryzen 7 7800X3D, Node 26.13.0, SQLite em disco, processos compilados e um simulador em loopback. A meta foi preservar 100% dos registros e manter o percentil 95 do atraso do loop de eventos abaixo de 50 ms durante a rajada. O atraso foi medido com `monitorEventLoopDelay` e resolução de 10 ms.

| Experimento | Mediana do atraso por rodada | P95 por rodada | Resultado |
| --- | --- | --- | --- |
| Antes de ceder tempo ao loop entre rajadas | 53–59 ms | 74–94 ms | Todos os registros, acima da meta de latência |
| Após ceder tempo com pausa e retomada do socket | 13–14 ms | 22–24 ms | Todos os registros, dentro da meta |

Cada cenário acima teve três rodadas de 100 mil linhas. A busca literal ASCII foi otimizada para filtrar no SQLite. Em três rodadas adicionais a busca pelo registro inicial ficou entre 89 e 99 ms, incluindo a inicialização do worker. A contagem de elementos renderizados no terminal ficou em 27 linhas no cenário de 30.012 recebidas com viewport de 1.366 × 850. O número de elementos muda com a altura disponível e o tamanho da fonte.

O ensaio de 185 segundos enviou oito registros ao todo. O sinal de exceção chegou após 122 segundos, seguido por um código de erro e uma marcação manual. Os três sinais geraram um único incidente. Duas linhas exteriores à janela foram excluídas. As outras seis permaneceram na janela e houve salvamento automático. O teste também verificou o silêncio entre emissões.

## Verificação da entrega

Na instalação limpa no Windows, os testes automatizados de unidade e integração passaram em Node.js 24.11.1 e 26.13.0. O Chrome 159 concluiu o fluxo de ponta a ponta, inclusive a importação e a marcação de um arquivo. O teste conferiu que a interface não fez nenhuma solicitação externa. O teste dos lançadores confirmou que a segunda inicialização preservou o mesmo processo e que a parada liberou a porta.

Com a versão de entrega no Node.js 26.13.0, as três rodadas finais de carga preservaram todos os 100 mil registros por rodada. O tempo por rodada variou de 810 a 847 ms e o P95 do atraso do loop ficou entre 27,71 e 28,74 ms. A pesquisa inicial levou de 80 a 93 ms. Esses números medem o simulador local com mensagens curtas. Não representam o volume que o console deve emitir.

Para repetir o ensaio com relógio real, mantenha a mesma compilação até o comando terminar. Os leitores são carregados sob demanda. Substituir os arquivos de um servidor em execução durante uma migração pode fazer o leitor novo consultar um esquema antigo. Encerre o monitor antes de reinstalar.

## O que ainda depende do aparelho

Nenhum simulador confirma a compatibilidade do firmware, o conteúdo real de `/dev/klog`, a emissão de eventos do jogo, a disponibilidade de sensores ou a causa de um fechamento. Para investigar o console real, siga o [procedimento de coleta](../README.md#coletar-durante-uma-partida) e compare o horário anotado com os registros do PC. A entrega de notificações pelo Windows depende da permissão do navegador e do estado do sistema.
