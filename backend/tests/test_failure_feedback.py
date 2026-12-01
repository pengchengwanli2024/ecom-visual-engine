from app.worker import failure_feedback


def test_failure_feedback_reports_gap():
    text = failure_feedback(
        "本地视觉模型：构图接近",
        score=7.48,
        pass_score=7.5,
        has_source_image=True,
    )
    assert "7.48" in text and "7.50" in text and "0.02" in text
    assert "货源图" not in text


def test_failure_feedback_flags_missing_source_image():
    text = failure_feedback(
        "货源图不可读",
        score=7.48,
        pass_score=7.5,
        has_source_image=False,
    )
    assert "未提供货源图" in text
    assert "补图后重试" in text


def test_failure_feedback_handles_unknown_score():
    text = failure_feedback(None, score=None, pass_score=7.5, has_source_image=True)
    assert "低于通过线" not in text
    assert text == ""
