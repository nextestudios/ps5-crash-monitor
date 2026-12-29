# Como contribuir

Para reportar um problema, [abra uma issue](https://github.com/nextestudios/ps5-crash-monitor/issues/new) com a versão do Windows, a versão do Node.js, os passos para reproduzir, o resultado esperado e o que ocorreu. Indique se aconteceu na coleta TCP, ao importar um arquivo ou no simulador.

## Privacidade dos registros

Issues e pull requests ficam públicos. Use mensagens sintéticas e substitua os identificadores por exemplos. Não anexe bancos SQLite, a pasta `data`, registros reais, TXT diários, arquivos `.prosperodmp`, relatórios FTP, tokens, arquivos de configuração pessoal ou imagens com informações da sua rede. Revise até mesmo diagnósticos sanitizados antes de compartilhar.

## Ambiente de desenvolvimento

Use Node.js 24.11 ou superior com npm. No diretório do projeto, execute os comandos abaixo no Windows.

```powershell
npm.cmd ci
npm.cmd run dev
```

O laboratório em [127.0.0.1:3100](http://127.0.0.1:3100) utiliza um servidor TCP simulado, exibe a identificação de simulação e grava os dados em `.lab/`. Ele dispensa console e conexão de rede externa. Para editar a interface com atualização automática, inicie `npm.cmd run dev:ui` em outro terminal e abra [127.0.0.1:5173](http://127.0.0.1:5173).

## Envio de alterações

As contribuições de código original seguem a [GPL versão 3](LICENSE) do projeto. Ao incluir material de terceiros, identifique a origem e preserve a licença e os créditos correspondentes.

1. Crie uma branch a partir de `main` em seu fork.
2. Para corrigir uma falha, inclua um teste que reproduza o caso com dados sintéticos.
3. Confira a compilação e os testes com `npm.cmd run build` e `npm.cmd test`. Para mudanças no painel, rode também `npm.cmd run test:e2e`.
4. Abra um pull request resumindo a alteração e os testes executados. Consulte os [testes adicionais](docs/TESTES.md) para mudanças em captura, recuperação ou lançadores.

Mantenha o cliente TCP passivo, a interface em português brasileiro e os dados no computador. Regras novas devem explicar o indicador e suas limitações. Uma palavra-chave isolada não permite concluir a causa de um fechamento.
