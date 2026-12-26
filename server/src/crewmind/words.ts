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
  'Somebody else pays for this plan, so only they can change it. You can cancel it here.':
    'Quelqu’un d’autre paie ce forfait, et lui seul peut le modifier. Vous pouvez l’annuler ici.',
  'The payment didn’t go through, so the plan is as it was. Check your card in Manage billing.':
    'Le paiement n’a pas abouti, le forfait reste donc inchangé. Vérifiez votre carte dans la gestion de la facturation.',
  'The payment service didn’t answer as expected. Nothing was changed. Try again in a minute.':
    'Le service de paiement n’a pas répondu comme prévu. Rien n’a été modifié. Réessayez dans une minute.',
  'That change can only start once the period you paid for ends. Cancel this plan, then choose the new one when it ends.':
    'Ce changement ne peut commencer qu’à la fin de la période déjà payée. Annulez ce forfait, puis choisissez le nouveau à son terme.',
  'There’s no paid plan to keep.': 'Il n’y a pas de forfait payant à conserver.',
  'The paid plan couldn’t be stopped, so nothing was deleted. Try again, or write to us.':
    'Le forfait payant n’a pas pu être arrêté, rien n’a donc été supprimé. Réessayez ou écrivez-nous.',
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
  'Somebody else pays for this plan, so only they can change it. You can cancel it here.':
    'Outra pessoa paga este plano, então só ela pode alterá-lo. Você pode cancelá-lo aqui.',
  'The payment didn’t go through, so the plan is as it was. Check your card in Manage billing.':
    'O pagamento não foi concluído, então o plano continua como estava. Verifique seu cartão na gestão da cobrança.',
  'The payment service didn’t answer as expected. Nothing was changed. Try again in a minute.':
    'O serviço de pagamento não respondeu como esperado. Nada foi alterado. Tente de novo em um minuto.',
  'That change can only start once the period you paid for ends. Cancel this plan, then choose the new one when it ends.':
    'Essa mudança só pode começar quando o período já pago terminar. Cancele este plano e escolha o novo quando ele acabar.',
  'There’s no paid plan to keep.': 'Não há plano pago para manter.',
  'The paid plan couldn’t be stopped, so nothing was deleted. Try again, or write to us.':
    'O plano pago não pôde ser interrompido, então nada foi excluído. Tente de novo ou escreva para nós.',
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
