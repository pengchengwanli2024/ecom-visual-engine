export function taskStatusLabel(status: string): string {
  switch (status) {
    case "PENDING":
      return "排队中";
    case "RENDERING":
      return "渲染中";
    case "QA_CHECK":
      return "质检中";
    case "PAUSED_FOR_APPROVAL":
      return "待审批";
    case "COMPLETED":
      return "已完成";
    case "FAILED":
      return "失败";
    case "CANCELLED":
      return "已取消";
    case "TIMED_OUT":
      return "已超时";
    default:
      return "处理中";
  }
}
