export const dispositionLabels = {
  automatic: "按邮件记录判断",
  verify: "待官方核验",
  missed: "确认漏转，待补转",
  sent: "已人工补转，待核对原件",
  qualified: "官方核验通过",
  closed: "核验结束，无需转发",
} as const;

export type DispositionAction = keyof typeof dispositionLabels;
export type Disposition = {
  action: DispositionAction;
  note: string;
  revision: number;
  at: string;
};

export function dispositionQueue(
  action: DispositionAction,
  recipientMatched: boolean,
) {
  if (action === "automatic") return undefined;
  if (action === "closed" || (recipientMatched && action !== "verify"))
    return "completed";
  return "decisions";
}
