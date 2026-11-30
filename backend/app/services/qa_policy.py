from app.config import get_settings


def is_approved_video_source(
    *,
    task_sku_id: str,
    request_sku_id: str,
    task_type: str,
    status: str,
    qa_score: float | None,
    output_url: str | None,
    pass_score: float | None = None,
) -> bool:
    """视频首帧必须是同一 SKU 已完成、达标且确有输出的场景图。"""
    if task_sku_id != request_sku_id or task_type != "scene" or status != "COMPLETED":
        return False
    if not output_url:
        return False
    threshold = get_settings().qa_pass_score if pass_score is None else pass_score
    return qa_score is None or qa_score >= threshold


def decide_after_qa(
    score: float,
    retry_count: int,
    *,
    pass_score: float,
    max_retries: int,
) -> str:
    """质检分流：低于通过线且仍有重试额度则换种子重跑，否则完成或失败。"""
    if score < pass_score and retry_count < max_retries:
        return "retry"
    if score >= pass_score:
        return "completed"
    return "failed"


def project_status_after_render(*, active: bool, paused: bool) -> str | None:
    """图片还在跑时不改批次状态；全部停下后，有待审视频则等待放行，否则完成。"""
    if active:
        return None
    return "AWAITING_VIDEO" if paused else "COMPLETED"
