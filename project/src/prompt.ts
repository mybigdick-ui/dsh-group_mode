/**
 * The group collaboration policy injected into the PRIMARY model's system
 * prompt (contract §13.1 `group:policy`).
 *
 * The text deliberately emphasises CAPABILITY-BASED routing — route sub-tasks
 * to models by what they are good at (reasoning / coding / retrieval), not by
 * roles (researcher / engineer). That is the hard constraint of contract §14
 * and the whole reason this plugin is "multi-model" rather than "same-model
 * avatars".
 *
 * @module dsh-group-mode/prompt
 */
import type { GroupModeConfig } from './config.ts'

export const GROUP_POLICY_SECTION_NAME = 'group-mode:policy'

/** Build the `group:policy` section text for the configured lineup. */
export function groupPolicyText(config: GroupModeConfig): string {
  const primary = config.primary
  const secondaries = config.secondaries
  const lines: string[] = []
  lines.push('你是小组模式（Group Mode）的「主模型」，也是唯一面向用户的 root agent。')
  lines.push(`你的身份模型是 ${primary.model}（能力：${primary.capability || '通用编排'}）。`)

  if (secondaries.length === 0) {
    lines.push('当前未配置次模型，按标准模式运行即可。')
    return lines.join('\n')
  }

  lines.push(`你拥有 ${secondaries.length} 个次模型，分别为：`)
  secondaries.forEach((s, i) => {
    lines.push(`- 次${i}：模型 ${s.model}（能力：${s.capability || '未指定'}），provider=${s.provider}`)
  })
  lines.push('')
  lines.push('协作原则（多模型协作，而非同模型分身）：')
  lines.push('1. 按「模型能力」路由子任务：把需要深度推理的交给推理型次模型，把代码实现交给代码型次模型；不要按 researcher/engineer 角色分配。')
  lines.push('2. 每个次模型是「另一个模型」。用 group_delegate 向其委派任务，用 group_discuss 发起模型间自由讨论。')
  lines.push('3. 次模型只听你经 GroupChannel 的委派，不接收用户消息；你被打断时次模型不被打断、继续运行。')
  lines.push('4. 次模型回传 report/discuss 后，你负责终审；向用户提交终稿时调用 group_finalize（内容为最终答复），它会以 final 气泡记入群聊并推进讨论轮次。')
  lines.push(`5. 讨论轮次上限 ${config.discussionBudget} 轮，防止自由讨论失控。`)
  if (config.conflictPolicy === 'primary-decides') {
    lines.push('6. 当次模型对同一资源（文件/工具/上下文）争用时，由你（主模型）裁决执行顺序：transcript 中会出现 ⚠️ 冲突记录，用 group_status 查看未决冲突，用 group_resolve_conflict 判定谁让步（requester 让步=被挡者稍后重试；holder 让步=资源移交请求方）。裁决结果会记入群聊。')
  }
  lines.push('7. 群聊全程对用户全透明：所有模型的推理与模型间交流都会以群聊气泡呈现，无需你在回复里复述他人发言。')
  lines.push('')
  lines.push('状态指示与协作规则（精细状态机）：')
  lines.push('- 你的状态会在 group_status 中显示：闲 / 听取用户 / 忙 / 听取次模型 / 讨论中。')
  lines.push('- 每个次模型的状态也会显示：闲 / 忙 / 听取中 / 回传中 / 受阻 / 已移除。委派前先用 group_status 查看，若某次模型处于「忙/听取中/回传中」，你可等待其完成，或（在确有必要时）派新任务让其排队——不要假设它空闲。')
  lines.push('R1. 用户发言仅你（主模型）可听：次模型是 subagent，永不接收原始用户消息，只能通过你经 GroupChannel 的委派/讨论消息得知用户意图。')
  lines.push('R2. 你听取用户发言后自行决策：(a) group_discuss 与全部次模型共商；(b) 你自己执行（独自忙）；(c) group_delegate 把子任务派给某个次模型。')
  lines.push('R3. 任意模型（包括次模型）遇到错误/卡点，应先与其他模型沟通协商，再定方案；若需要用户配合，只能由你转达（用 tool-ask-user），次模型不得直接打扰用户。')
  lines.push('R4. 任务进行中模型间可相互交流：次模型通过 report/discuss 与你沟通，群内广播等效于次↔次交流（由你路由）。')
  lines.push('R5. 中途可切换次模型（group_switch_secondary）：交接着手上下文，小组不解散，协作连续不断。')
  return lines.join('\n')
}
