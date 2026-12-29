# Arquitetura

## Fronteiras de execução

```text
PS5 /dev/klog → klogsrv → TCP IPv4 → Node.js
                                         ├─ arquivos brutos por sessão
                                         ├─ SQLite em modo WAL
                                         ├─ Socket.IO / WebSocket → React
                                         └─ HTTP local ↔ consultas, configuração e exportações
Arquivo local → HTTP em loopback → importador → sessão isolada no mesmo SQLite
```

[server/index.ts](../server/index.ts) é o ponto de entrada de produção. [server/app.ts](../server/app.ts) reserva `127.0.0.1:3000` antes de abrir o banco ou conectar ao console. Vite compila o frontend em `web/`, servido pelo mesmo processo HTTP. A aplicação de produção não executa o servidor de desenvolvimento.

O navegador usa React, TypeScript, Tailwind, componentes shadcn/ui, ícones Lucide, Recharts e TanStack Virtual. A comunicação contínua ocorre por Socket.IO restrito ao transporte WebSocket. O navegador não abre sockets com o console.

## Coleta

[connection.ts](../server/connection.ts) cria um `net.Socket` sem escritas de aplicação. Uma instalação nova começa sem IP e permite importar registros. Com a conexão automática ativa, a primeira tentativa ocorre ao salvar um IP de rede local. As próximas inicializações reutilizam o destino salvo no SQLite. O prazo padrão de seis segundos só corre até o estabelecimento do TCP. Depois disso são usados keepalive da pilha de rede e eventos do socket. Após cinco segundos sem bytes, o rótulo volta a “Conectado aguardando registros”. O socket permanece aberto.

Os estados são desconectado, conectando, conectado aguardando registros, recebendo registros, erro e reconectando. Uma falha programa tentativas de 1, 2, 4, 8, 16 e até 30 segundos. Uma sessão começa quando o TCP é aceito e continua após uma queda transitória. Troca de destino, parada manual, encerramento do aplicativo ou perda sem reconexão encerram a sessão. Uma marcação manual desconectada pode abrir uma sessão sem dados, identificada pela lacuna.

[stream.ts](../server/stream.ts) grava os bytes antes de decodificar. Os segmentos numerados ficam em `data/raw/<id>/`, com rotação configurável. O separador de linha é LF. Um CR imediatamente anterior ao LF integra o delimitador de apresentação. Fragmentos pendentes são preservados entre pacotes e a linha final incompleta é sinalizada em uma interrupção. UTF-8 inválido pode ser exibido com caracteres de substituição. Linhas excepcionalmente longas são divididas em fragmentos de até 256 KiB, respeitando a fronteira UTF-8. O original permanece intacto no arquivo.

[capture.ts](../server/capture.ts) confirma o lote a cada 100 ms, mil registros ou aproximadamente um milhão de caracteres, o que ocorrer primeiro. O coletor sincroniza o arquivo bruto antes do commit do lote e atualiza no mesmo commit as linhas, os agregados, as amostras, os incidentes e o cursor cumulativo em bytes. O leitor TCP cede tempo de execução em rajadas para permitir que a API, os temporizadores e o WebSocket avancem.

## Incidentes e evidências

O buffer circular tem 122 posições de um segundo. Cada posição referencia os IDs do trecho no SQLite. As duas posições adicionais cobrem os extremos parciais. O volume de linhas dentro de um segundo não encurta a janela. Ao abrir um incidente, uma busca no índice temporal localiza o início exato em `T − 120.000 ms`. A janela vai até `T + 60.000 ms`, com extremos inclusivos. O instante de referência é a primeira correspondência ou marcação.

Uma correspondência de nível POSSIBLE CRASH cria um incidente quando não há um grupo aplicável. Durante a janela posterior, sinais de processo compatível são associados ao grupo. Nomes explicitamente diferentes podem abrir grupos separados. Sem processo informado, a proximidade temporal é uma heurística sujeita a ambiguidade. O monitor preserva os campos disponíveis na primeira ocorrência e pode completar dados com evidências próximas. Uma marcação do usuário em um grupo existente altera a origem para manual e automática. Ela não prolonga indefinidamente a janela.

Ao encerrar uma sessão antes de completar o minuto posterior, a janela fica sinalizada como interrompida. Uma queda da fonte abre uma lacuna até a reconexão ou o encerramento da sessão. O relatório inclui as lacunas que se sobrepõem à janela, mesmo quando começaram antes dela. Uma queda de conexão por si só não cria um incidente. [analysis.ts](../server/analysis.ts) associa evidências a categorias e recomendações determinísticas. A confiança é qualitativa e se refere à associação com a categoria. Não é uma probabilidade de defeito.

O resumo é limitado a uma seleção de linhas vizinhas, alertas, erros e ao disparador. A linha do tempo limita trechos extensos a 4.096 caracteres. O terminal paginado e a exportação mantêm a janela original completa. O Markdown é salvo automaticamente na tabela `reports` ao encerrar a janela e pode ser gerado provisoriamente durante a captura.

## Dados locais e falhas

[database.ts](../server/database.ts) utiliza `node:sqlite`, WAL, `synchronous=FULL`, chaves estrangeiras e transações. As principais tabelas são as seguintes.

| Tabela | Responsabilidade |
| --- | --- |
| config | Endereço, regras, preferências e limites |
| sessions | Metadados, origem, contagens, cursor confirmado e datas |
| logs | Texto original de cada linha, sequência, horário, classificação e evidências |
| incidents e reports | Referência à janela, estado, proteção, observações e diagnóstico compartilhável |
| manual_marks | Primeira marcação manual, horário disponível, origem e posição exata na sequência |
| gaps | Interrupções da coleta |
| samples e buckets | Medições explícitas e agregados por segundo |
| pending_cleanup | Fila durável de remoção dos arquivos pertencentes a sessões já removidas |

Índices cobrem sessão e ID, sequência, tempo, severidade, processo, indicadores de título e amostras. O texto livre pode exigir varredura. As consultas caras usam um worker com conexão SQLite de leitura. Cada exportação tem seu próprio worker com controle de fluxo, limitado a duas exportações simultâneas. O terminal usa páginas de até 1.500 linhas, também limitadas por tamanho. Uma quebra na sequência recebida ou uma reconexão do navegador dispara a leitura da página atual no banco. A coleta continua quando o usuário pausa a visualização.

Se o processo terminar de forma inesperada, a próxima abertura retoma a leitura dos segmentos a partir do último cursor confirmado e fecha a sessão como recuperada. Para os bytes ainda sem registro no banco, usa o horário de gravação do segmento como referência de recuperação. A granularidade de tempo desse trecho pode ser inferior à da captura normal. Falha de disco, perda de energia ou dados não enviados pela rede podem causar perda irrecuperável. O sistema não promete recuperar bytes que nunca foram gravados.

A retenção é verificada no início, ao salvar a configuração e a cada minuto. As sessões elegíveis mais antigas são removidas com seus arquivos e relatórios. Toda sessão com incidente protegido fica fora da limpeza, assim como uma sessão ativa. A ocupação inclui banco, WAL, memória compartilhada em disco e originais contabilizados. A medição pode atrasar alguns segundos. O limite configurado é uma meta de retenção e não uma reserva de disco.

## Importação e privacidade

[importer.ts](../server/importer.ts) valida tamanho e extensão, salva um arquivo temporário com nome interno e passa a análise a um worker. Uma primeira leitura determina se todos os registros têm horário verificável. A segunda envia lotes com confirmação ao escritor. Sessões importadas incompletas são descartadas em caso de falha. A entrada original nunca determina um caminho de escrita. A cópia do arquivo importado permanece única, independentemente da rotação do TCP.

No modo sem horário, zero é uma sentinela interna exibida como horário indisponível. O contexto vai da linha de referência menos 120 até a referência mais 60. Correspondências de processo compatível com até 12 linhas de distância da referência são agrupadas. A idade para retenção é contada a partir da importação. A marcação em arquivo ou sessão encerrada é feita pela linha escolhida no histórico.

O servidor valida host e origem e exige cabeçalho local e corpo de tipo previsto nas alterações. A política de conteúdo restringe a interface a recursos locais. React renderiza texto sem inserir HTML da fonte. Expressões editáveis usam RE2JS e os filtros SQL são parametrizados. A parada pelo lançador requer um segredo efêmero da pasta local da instância. O sistema pressupõe um computador e uma conta Windows de confiança. Outros processos sob a mesma conta podem ler dados locais.

A exportação de diagnóstico usa vocabulário permitido para sinais, códigos e referências, deixando texto livre e identificadores desconhecidos fora do arquivo. A exportação comum pode conter dados privados. O CSV protege células com prefixos interpretáveis como fórmulas. Para fidelidade byte a byte, use **Original da sessão inteira**.
