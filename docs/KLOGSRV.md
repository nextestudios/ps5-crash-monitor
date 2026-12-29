# Comunicação com o klogsrv

## Fonte analisada

A revisão de referência é [c1b64bd do repositório ps5-payload-dev/klogsrv](https://github.com/ps5-payload-dev/klogsrv/tree/c1b64bd3d3b069a09b1a173a82858cba97a5656f). O monitor implementa um cliente independente. Não inclui código do servidor do console, SDK ou payload.

- O [README do projeto](https://github.com/ps5-payload-dev/klogsrv/blob/c1b64bd3d3b069a09b1a173a82858cba97a5656f/README.md#usage) descreve uma conexão de leitura na porta TCP 3232.
- A [rotina que encaminha os bytes](https://github.com/ps5-payload-dev/klogsrv/blob/c1b64bd3d3b069a09b1a173a82858cba97a5656f/main.c#L86-L163) abre o dispositivo para leitura. O servidor lê blocos de até 255 bytes e escreve o conteúdo lido nos sockets conectados. Uma escrita incompleta pode encerrar aquele cliente.
- A [inicialização do servidor](https://github.com/ps5-payload-dev/klogsrv/blob/c1b64bd3d3b069a09b1a173a82858cba97a5656f/main.c#L310-L366) seleciona a porta, permite alterar a notificação de inicialização e encaminha o conteúdo de `/dev/klog`. Não há opção para escolher um arquivo de saída no PS5.

O monitor não envia comandos, credenciais, sondas de jogo ou mensagens de aplicação ao socket do klogsrv. O estabelecimento e o encerramento do TCP e a manutenção de conexão são feitos pela pilha de rede do sistema operacional. O navegador usa apenas o serviço local.

O [FTP opcional](../README.md#capturar-relatórios-por-ftp) é uma conexão independente ao [ftpsrv](https://github.com/ps5-payload-dev/ftpsrv). A capacidade de baixar um relatório depende de o console anunciar um caminho reconhecido e manter o arquivo acessível por tempo suficiente. A porta 3232 entrega somente os registros do klogsrv.

## O que o fluxo permite observar

TCP entrega uma sequência de bytes. A fronteira entre blocos enviados não define a fronteira de uma linha. A fonte não fornece um esquema obrigatório de registro, codificação, relógio, mensagem de identificação, batimento periódico, telemetria, indicador de término de jogo ou consulta histórica. É possível perder mensagens em uma interrupção de rede. O monitor não tem como requisitar reprodução ou confirmar que o dispositivo nunca descartou dados.

Uma sessão ao vivo usa o relógio do computador quando a linha é completada, com milissegundos. Duas linhas podem compartilhar o mesmo horário. A sequência local preserva a ordem. Os arquivos brutos de uma sessão TCP são concatenáveis em ordem numérica. Em uma reconexão, o monitor fecha um fragmento de linha pendente para não juntá-lo ao novo fluxo. O arquivo bruto recebe somente os bytes originais, sem marcadores extras entre conexões.

As fontes consultadas não confirmam compatibilidade com todas as versões de firmware, inclusive **14.42**. A versão exibida no painel é uma informação preenchida manualmente. Uma porta aberta confirma a conexão àquele endereço. A validação funcional no aparelho exige verificar registros reais compatíveis com o conteúdo esperado.

## Como interpretar um possível crash

A aplicação procura sinais e padrões de texto. As regras de acesso inválido, exceções, encerramento, erro fatal e pânico do kernel podem abrir incidentes. Falhas de alocação e GPU são críticas por padrão. Erros de I/O entram como erros, e uma desconexão observada pelo cliente só produz uma lacuna. Esses níveis podem ser editados pelo usuário.

Uma linha com `SIGSEGV` pode ser relevante para falha de acesso à memória sem provar dano de hardware. Um encerramento pode ser voluntário. Uma mensagem de pânico do kernel não deve ser atribuída ao jogo sem comprovação. `eboot.bin` é um nome genérico de executável. A lista de observação inclui GTA VI, variações textuais e os indicadores PPSA01547, PPSA29660 e PPSA38500. Não foi comprovado que esses IDs identificam o título. O filtro **Só GTA VI** seleciona correspondências diretas da regra de referência, sem atribuir todas as mensagens ao jogo.

Os dados mais úteis durante a investigação são o horário observado do fechamento, o comportamento da interface do PS5, a ação imediatamente anterior no jogo, a versão do jogo e quais plugins estavam ativos. Use sessões comparáveis e observe se o mesmo sinal, processo, código ou módulo aparece novamente.

## Telemetria e unidades

O monitor reconhece rótulos explícitos de temperatura de CPU, GPU ou SoC em °C, memória utilizada e disponível em unidades indicadas, frequência em kHz, MHz ou GHz, e FPS identificado. Registra também menções explícitas de evento térmico ou erro de armazenamento. Os reconhecedores estão em [rules.ts](../server/rules.ts). Esses formatos de leitura são heurísticas locais, sem garantia de que o klogsrv os produzirá.

Não há consulta a sensores do console ou do computador. Cada valor aponta para a linha correspondente. Uma série exibe até 120 medições recentes da mesma unidade. Uma única amostra mostra o valor, sem desenho de tendência. Eventos textuais mostram a última ocorrência. Ausência de informação aparece como **Telemetria indisponível**. Não se deve concluir que a temperatura está normal, ou que o FPS é zero, pela ausência de medições.

## Solução de problemas

| Sintoma | Verificação sugerida |
| --- | --- |
| Conectado aguardando registros | Aguarde uma saída natural do sistema. Pode haver pouca atividade ou ausência de mensagens úteis. O monitor não desconecta por silêncio. |
| ECONNREFUSED | Confira o endereço, se a porta configurada corresponde ao serviço e se o klogsrv está aceitando conexões. |
| ETIMEDOUT ou destino inacessível | Confira IP, rota local, isolamento entre dispositivos, Wi-Fi e regras de rede do PC. Não abra a porta na internet. |
| ECONNRESET ou conexão encerrada | Observe a lacuna na sessão e a tentativa seguinte. A queda isolada não comprova encerramento de jogo. |
| O jogo fechou sem mensagens | Use a marcação manual. O processo pode não ter emitido algo visível no klog. |
| Faltam mensagens antigas | A captura cobre somente o que chegou ao computador. Importe outro arquivo existente se houver. |
| Falha ao iniciar | Verifique se outra aplicação usa a porta 3000. Consulte `data/servidor.log` e não execute cópias da aplicação sobre o mesmo banco. |
| Falha de armazenamento | Confira permissões e espaço livre. Preserve a pasta de dados, encerre e reinicie. A recuperação não restaura bytes que não chegaram ao disco. |
| Sem aviso do Windows | Confira a permissão do site, a aba aberta e a configuração de notificações do Windows. O painel também exibe um aviso interno. |
