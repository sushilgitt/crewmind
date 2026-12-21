/*
 * The French and the Portuguese of what only CrewMind's routes and ceilings
 * say — `billing.ts`, `ceilings.ts` — beside the core's (`../words.ts`).
 * Key for key: a message added to one table is added to the other.
 */
type Like = [RegExp, (m: RegExpExecArray) => string][]

const HOLDS =
  /^That plan holds (\d+) people and this workspace has (\d+), counting invitations that are waiting\. Remove people or cancel invitations first\.$/

export const ERRORS_FR: Record<string, string> = {
  'Only the server’s owner can answer a plan request.': 'Seul le propriétaire du serveur peut répondre à une demande de forfait.',
  'Say whether to approve the request.': 'Indiquez s’il faut approuver la demande.',
  'That request isn’t waiting any more.': 'Cette demande n’est plus en attente.',
  'Only the workspace’s owner can see or change its plan.':
    'Seul le propriétaire de l’espace de travail peut voir ou modifier son forfait.',
  'Choose one of the plans.': 'Choisissez l’un des forfaits.',
  'Billing isn’t set up yet, so plans can’t be changed here. Write to us and we’ll help.':
    'La facturation n’est pas encore configurée, le forfait ne peut donc pas être modifié ici. Écrivez-nous et nous vous aiderons.',
  'AI agents, tokens and connections need a paid plan. Upgrade the plan in Settings.':
    'Les agents IA, les jetons et les connexions nécessitent un forfait payant. Passez à un forfait supérieur dans les Paramètres.',
  'A feedback page needs a paid plan. Upgrade the plan in Settings.':
    'Une page de retours nécessite un forfait payant. Passez à un forfait supérieur dans les Paramètres.',
  'This workspace has as many people as its plan holds. Upgrade the plan in Settings to invite more.':
    'Cet espace de travail compte autant de personnes que son forfait le permet. Passez à un forfait supérieur dans les Paramètres pour en inviter davantage.',
  'This workspace is full. Ask its owner to upgrade the plan.':
    'Cet espace de travail est complet. Demandez à son propriétaire de passer à un forfait supérieur.',
  'This workspace is out of storage on its plan. Upgrade the plan in Settings, or delete some files.':
    'Cet espace de travail n’a plus d’espace de stockage avec son forfait. Passez à un forfait supérieur dans les Paramètres ou supprimez des fichiers.',
}

export const ERRORS_FR_LIKE: Like = [
  [
    HOLDS,
    (m) =>
      `Ce forfait accepte ${m[1]} personnes et cet espace de travail en compte ${m[2]}, invitations en attente comprises. Retirez des personnes ou annulez des invitations d’abord.`,
  ],
]

export const ERRORS_PT: Record<string, string> = {
  'Only the server’s owner can answer a plan request.': 'Só o proprietário do servidor pode responder a um pedido de plano.',
  'Say whether to approve the request.': 'Diga se o pedido deve ser aprovado.',
  'That request isn’t waiting any more.': 'Esse pedido já não está à espera.',
  'Only the workspace’s owner can see or change its plan.': 'Só o proprietário do espaço de trabalho pode ver ou alterar o plano.',
  'Choose one of the plans.': 'Escolha um dos planos.',
  'Billing isn’t set up yet, so plans can’t be changed here. Write to us and we’ll help.':
    'A cobrança ainda não está configurada, então o plano não pode ser alterado aqui. Escreva para nós e ajudaremos.',
  'AI agents, tokens and connections need a paid plan. Upgrade the plan in Settings.':
    'Agentes de IA, tokens e conexões exigem um plano pago. Mude para um plano superior nas Configurações.',
  'A feedback page needs a paid plan. Upgrade the plan in Settings.':
    'Uma página de feedback exige um plano pago. Mude para um plano superior nas Configurações.',
  'This workspace has as many people as its plan holds. Upgrade the plan in Settings to invite more.':
    'Este espaço de trabalho já tem o número de pessoas que o plano comporta. Mude para um plano superior nas Configurações para convidar mais.',
  'This workspace is full. Ask its owner to upgrade the plan.':
    'Este espaço de trabalho está cheio. Peça ao proprietário para mudar para um plano superior.',
  'This workspace is out of storage on its plan. Upgrade the plan in Settings, or delete some files.':
    'Este espaço de trabalho ficou sem armazenamento no plano atual. Mude para um plano superior nas Configurações ou exclua alguns arquivos.',
}

export const ERRORS_PT_LIKE: Like = [
  [
    HOLDS,
    (m) =>
      `Esse plano comporta ${m[1]} pessoas e este espaço de trabalho tem ${m[2]}, contando os convites pendentes. Remova pessoas ou cancele convites primeiro.`,
  ],
]
