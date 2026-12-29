import { categories, type Category, type Hypothesis, type Report, PRE_MS } from '../shared/model.js'

const guidance: Record<Category, [string, string]> = {
  'Aplicação ou jogo': [
    'Há um sinal de encerramento ou uma exceção de aplicação.',
    'Confirme se o jogo fechou nesse horário e compare o mesmo ponto da partida com outras sessões.',
  ],
  'Acesso inválido à memória': [
    'O fluxo contém um indicador de falha de acesso.',
    'Compare o sinal, o módulo e o processo em novas ocorrências. Uma exceção de software não demonstra falha física.',
  ],
  'Esgotamento de memória': [
    'A fonte registrou dificuldade de alocação.',
    'Verifique se há medidas explícitas de memória disponível antes da falha e compare sessões de durações diferentes.',
  ],
  GPU: [
    'Há uma mensagem relacionada à execução gráfica.',
    'Compare o momento do erro gráfico com o fechamento e procure o mesmo padrão em outras sessões.',
  ],
  Armazenamento: [
    'Foi registrado um erro de leitura ou escrita.',
    'Verifique a sequência de operações e se o mesmo erro aparece em sessões sem encerramento.',
  ],
  'Sistema operacional': [
    'Há uma mensagem crítica do sistema.',
    'Registre se o painel do console permaneceu responsivo e se houve reinício. Diferencie falha da aplicação de falha do sistema.',
  ],
  'Plugins ou componentes adicionais': [
    'A mensagem cita uma falha em componente adicional.',
    'Compare sessões com listas diferentes de plugins e a mesma versão do jogo. Uma coincidência não comprova a causa.',
  ],
  Conectividade: [
    'Há um alerta de rede no contexto ou uma lacuna na coleta.',
    'Confira a estabilidade da rede local e o estado do klogsrv. Uma lacuna só limita o que foi observado.',
  ],
  'Causa desconhecida': [
    'Os dados não permitem associar o evento a uma categoria específica.',
    'Anote a ação realizada, o horário, a versão do jogo e o que ficou visível no console. Repita a observação em outra sessão.',
  ],
}

export function analyze(input: Omit<Report, 'hypotheses' | 'missing'>): Report {
  const { incident: i, session: s, evidence, gaps } = input
  const hypotheses: Hypothesis[] = []
  for (const category of categories.slice(0, -1)) {
    const rows = evidence.filter(
      (row) =>
        row.findings.categories?.includes(category) &&
        (!i.process || !row.process || i.process.toLowerCase() === row.process.toLowerCase()),
    )
    const connection = category === 'Conectividade'
    if (!rows.length && !(connection && gaps.length)) continue
    const direct = rows.find((row) => row.id === i.triggerId)
    // Multiple rules can be different descriptions of the very same word.
    // Only distinct corroborating lines in the same process can raise confidence.
    const corroborated =
      direct?.process &&
      rows.some(
        (row) =>
          row.id !== direct.id &&
          row.text !== direct.text &&
          row.process?.toLowerCase() === direct.process?.toLowerCase() &&
          (row.findings.signal || row.findings.code || row.findings.module),
      )
    const confidence = connection ? 'Baixa' : corroborated ? 'Alta' : direct ? 'Moderada' : 'Baixa'
    const [why, recommendation] = guidance[category]
    hypotheses.push({
      category,
      confidence,
      why,
      recommendation,
      lines: rows.slice(0, 8).map((row) => row.seq),
    })
  }
  if (!hypotheses.length || hypotheses.every((h) => h.category === 'Conectividade')) {
    const category = 'Causa desconhecida'
    const [why, recommendation] = guidance[category]
    hypotheses.unshift({ category, confidence: 'Baixa', why, recommendation, lines: [] })
  }
  const missing: string[] = []
  if (!i.process) missing.push('Processo envolvido não identificado.')
  if (!i.code) missing.push('Sem código de erro associado.')
  if (!i.signal) missing.push('Nenhum sinal explícito de exceção associado.')
  if (!i.module) missing.push('Módulo envolvido não identificado.')
  if (!s.game) missing.push('Versão do jogo não informada.')
  if (!s.plugins) missing.push('Plugins ativos não informados.')
  if (s.timing === 'order')
    missing.push(
      'Horários ausentes, incompletos ou fora de ordem. O contexto usa até 120 linhas antes e 60 depois, sem estimar segundos.',
    )
  else if (i.ts - s.start < PRE_MS)
    missing.push('A sessão começou há menos de 120 segundos no momento da marcação.')
  if (i.state === 'collecting')
    missing.push('A coleta dos 60 segundos posteriores ainda está em andamento.')
  if (i.state === 'interrupted')
    missing.push('A sessão terminou antes de completar os 60 segundos posteriores.')
  if (gaps.length) missing.push('Houve uma interrupção ou ausência de conexão na janela.')
  if (!input.total) missing.push('A janela não contém registros do console.')
  if (i.mode === 'manual') missing.push('Marcação manual sem confirmação explícita de crash pela fonte.')
  return { ...input, missing, hypotheses }
}
