# PS5 Crash Monitor

Aplicação local para Windows que ajuda a investigar o fechamento inesperado de jogos no PlayStation 5. Receba os registros do [klogsrv](https://github.com/ps5-payload-dev/klogsrv) em tempo real ou importe um arquivo existente. O painel, o banco de dados e os relatórios ficam no computador.

[**Baixar o projeto em ZIP**](https://github.com/nextestudios/ps5-crash-monitor/archive/refs/heads/main.zip) · [Documentação](docs/ARQUITETURA.md) · [Limitações do klogsrv](docs/KLOGSRV.md) · [Como contribuir](CONTRIBUTING.md)

![Painel do PS5 Crash Monitor durante um teste com o simulador TCP](docs/painel-simulacao.png)

*Captura do ambiente de simulação. Os registros de teste ficam separados das sessões reais.*

## O que você pode investigar

- Acompanhe o terminal em tempo real, pause a visualização e filtre por texto, expressão regular, severidade ou processo.
- Revise os **120 segundos anteriores e 60 posteriores** a um sinal de possível crash. Clique em **Marcar crash manualmente** se o jogo fechar sem emitir uma mensagem explícita.
- Compare sessões por versão do jogo, firmware informado, plugins, erros e incidentes.
- Importe LOG, TXT, CSV ou JSON. Exporte um diagnóstico em Markdown com indicadores selecionados e sem o texto livre dos registros.

O monitor lê a saída que o klogsrv já disponibiliza. Não instala software no console nem altera o jogo ou o firmware. A compatibilidade depende do ambiente e do conteúdo efetivamente recebido.

## Comece por aqui

1. [Baixe o ZIP](https://github.com/nextestudios/ps5-crash-monitor/archive/refs/heads/main.zip) e extraia o projeto para uma pasta local com permissão de escrita. Evite pastas sincronizadas se quiser manter os registros exclusivamente neste computador.
2. Tenha o [Node.js](https://nodejs.org/) 24.11 ou superior, com npm. A instalação foi verificada no Windows com Node.js 26.13. A primeira instalação precisa de internet para baixar as dependências.
3. Dê dois cliques em [Instalar.bat](Instalar.bat). O instalador verifica o ambiente, reproduz as dependências do arquivo de versões, compila a aplicação e prepara o SQLite. Não precisa alterar a política do PowerShell.
4. Dê dois cliques em [Iniciar.bat](Iniciar.bat). O servidor roda em segundo plano e abre o navegador. Se faltar a compilação, o inicializador chama o instalador. Repetir o clique reutiliza o servidor local.
5. Em [localhost:3000](http://localhost:3000), escolha **Configurar PS5** ou **Importar arquivo**. A instalação começa sem IP definido. Para receber logs, informe o endereço do seu PS5 e a porta TCP do klogsrv, normalmente **3232**. Ao salvar o primeiro endereço com **Conectar ao iniciar** ativo, o monitor tenta abrir a conexão.
6. Para desligar o monitor e fechar a sessão, use [Encerrar.bat](Encerrar.bat). Fechar a aba deixa o coletor ativo. Desligar ou suspender o computador interrompe a coleta.

O uso cotidiano dispensa terminal, Vite em execução, serviços na nuvem e chaves de IA. Após a instalação, todos os recursos do painel são locais.

## Coletar durante uma partida

- Deixe o klogsrv já instalado em execução e conecte o PC e o PS5 à mesma rede de confiança. Não exponha a porta 3232 à internet.
- Em **Configurações → Conexão**, confirme IP, porta e firmware. **Testar conexão** verifica a acessibilidade TCP. O monitor não envia comandos ao console. Se já houver uma conexão ativa com o mesmo destino, o teste indica isso sem criar outro cliente.
- Em **Configurações → Sessão**, informe versão do jogo, plugins e observações para as próximas sessões. Uma sessão em andamento pode ser editada em **Histórico de sessões**.
- Volte a **Visão geral**. **Conectado aguardando registros** significa que o TCP está aberto. O silêncio é permitido. Um erro de rede aparece com a próxima tentativa quando a reconexão está ativa.
- Para obter contexto completo, inicie a captura pelo menos dois minutos antes de reproduzir o problema. Se o GTA VI fechar e o PS5 continuar funcionando, clique em **Marcar crash manualmente** imediatamente e mantenha a captura por pelo menos mais um minuto.
- Abra **Incidentes**, revise as evidências e anote o que acontecia no jogo, se houve código na tela e se a interface do console permaneceu ativa. O monitor não pode verificar essas informações sozinho.
- Quando um sinal e sua marcação entram no mesmo incidente, a janela continua ancorada na primeira ocorrência. A linha do tempo e o diagnóstico preservam o instante da primeira marcação e sua posição entre os registros. Cliques repetidos no mesmo grupo preservam essa referência.

Uma desconexão é registrada como interrupção da coleta. Ela não cria um incidente. A reconexão automática mantém a sessão atual. O botão **Desconectar** encerra a sessão. Se for usado antes do fim da janela posterior, a coleta é sinalizada como interrompida.

## Analisar um arquivo depois da partida

Abra **Histórico de sessões → Importar arquivo**. A importação funciona mesmo com o console desconectado e não altera os contadores da sessão TCP. O arquivo passa do navegador para o servidor no mesmo PC. O monitor preserva o original e aplica as regras locais aos registros.

| Formato | Conteúdo aceito | Limite |
| --- | --- | --- |
| LOG e TXT | Texto UTF-8 separado por LF ou CRLF, incluindo o TXT exportado pelo monitor | 128 MB |
| JSON | Lista de objetos com `text` ou `message` e, opcionalmente, `ts` ou `timestamp` | 16 MB |
| CSV | Cabeçalho e coluna `registro`, `text` ou `message`. Horário em `horario_utc`, `ts` ou `timestamp` | 128 MB |

Cada importação aceita até um milhão de registros. Para usar tempo real, forneça ISO 8601 com data, hora e fuso em todas as linhas, em ordem crescente ou com empates. Exemplo de prefixo válido é `2026-12-28T21:30:00.250-03:00`. O JSON também aceita milissegundos Unix numéricos. Horários incompletos, ausentes ou fora de ordem levam ao modo **ordem de linhas**. Nele, o contexto é de até 120 linhas anteriores e 60 posteriores. Não há conversão inventada de linhas para segundos.

Em uma sessão importada ou encerrada, abra **Abrir registros**, clique no número da linha mais próxima da falha e escolha **Marcar nesta linha**. O botão superior em uma sessão histórica também permite digitar o número. A marcação é vinculada àquela sessão. No histórico, selecione de duas a quatro sessões para comparar configurações, contagens e indícios recorrentes.

**O klogsrv oficial não grava automaticamente um arquivo no PS5.** Para usar um arquivo depois, ele precisa já existir ou ter sido coletado por outro meio. Este projeto não instala um gravador no console e não recupera trechos que nunca foram entregues a um cliente.

## Terminal e diagnóstico

- **Pausar** congela a visualização. **Retomar** volta às linhas recentes. **Limpar visualização** mantém o banco e os arquivos originais. **Restaurar histórico** desfaz o corte visual.
- Clique no número para selecionar uma linha. Use Shift para marcar um intervalo da página. O botão de cópia individual aparece na própria linha. É possível combinar pesquisa, severidade, processo e o filtro **Só GTA VI**.
- A pesquisa ignora diferenças de maiúsculas e minúsculas. O botão de expressão regular usa RE2. Retroreferências e lookaround não fazem parte dessa sintaxe. As setas no rodapé navegam pelo histórico. Esc fecha o modo de tela cheia.
- Em **Configurações → Regras**, adicione, edite, ative ou desative um padrão. Depois de aplicar a regra, clique em **Salvar alterações**. Mudanças valem para as próximas linhas e novas importações. A maior severidade encontrada prevalece.
- **Erros** inclui ERROR, CRITICAL e POSSIBLE CRASH. **Possíveis crashes** conta incidentes agrupados, inclusive os manuais. Os indicadores de título foram fornecidos para investigação. Uma referência a um título ou executável sozinha não comprova um crash.
- Em **Configurações → Notificações** permita avisos no navegador. A exibição pelo Windows depende da permissão do site, de uma aba aberta e das preferências de notificações do sistema.
- **Exportar** oferece TXT com metadados, LOG com o texto por linha, JSON e CSV. O conteúdo respeita os filtros e inclui todas as páginas correspondentes. A opção **Original da sessão inteira** entrega os bytes confirmados sem reconstruir as linhas ou aplicar filtros. Esses arquivos podem conter dados pessoais.
- **Exportar diagnóstico para IA** gera um Markdown local com indicadores reconhecidos, cronologia, lacunas, hipóteses e perguntas. Ele omite texto livre, credenciais, IP, nomes de plugins, identificadores livres e observações. Revise o arquivo antes de enviá-lo a terceiros. Nada é enviado automaticamente.

## Dados e retenção

O arquivo `data/monitor.sqlite` contém configurações, sessões, eventos, incidentes e relatórios. Os brutos ficam em `data/raw/<sessão>/`. O monitor cria esses dados na primeira preparação. Para backup consistente, encerre o monitor e copie a pasta `data` inteira. Ela não tem criptografia própria. Proteja a conta e os arquivos do Windows.

Os padrões são 30 dias de retenção, limite de 2 GB e rotação dos arquivos TCP a cada 16 MB. A limpeza remove sessões encerradas elegíveis e seus arquivos, começando pelas mais antigas. Incidentes nascem protegidos e preservam toda a sessão. O limite é flexível para não interromper uma captura ou apagar incidentes protegidos. Um aviso informa quando o limite não puder ser cumprido. Confira o espaço livre periodicamente.

## Contribuições

Para reproduzir problemas sem um console, use o [laboratório local](docs/TESTES.md#separação-dos-ambientes). Consulte o [guia de contribuição](CONTRIBUTING.md) antes de abrir uma issue ou enviar uma alteração. Preserve a privacidade dos registros e use exemplos sintéticos.

Este é um projeto independente, sem vínculo com a Sony, PlayStation ou as desenvolvedoras dos jogos.

## Referências

- [Arquitetura, persistência e recuperação](docs/ARQUITETURA.md)
- [Análise do klogsrv, limites e solução de problemas](docs/KLOGSRV.md)
- [Desenvolvimento, testes e medições](docs/TESTES.md)
- [Recursos visuais e licenças](docs/ASSETS.md)

## Licença

O código original do PS5 Crash Monitor é distribuído sob a [GNU General Public License, versão 3](LICENSE), com o identificador [GPL-3.0-only](https://spdx.org/licenses/GPL-3.0-only.html). O programa é fornecido sem garantia, nos termos da licença.

As dependências, fontes, ícones e componentes de terceiros mantêm suas próprias licenças. Consulte os [créditos e avisos de terceiros](docs/ASSETS.md). O klogsrv é um projeto independente e seu código não faz parte deste repositório.
