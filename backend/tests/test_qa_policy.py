from app.services.qa_policy import decide_after_qa


def test_unknown_score_retries_then_fails():
    # 质检没给分数（模型输出无法解析等）不能当通过：先重试，额度用尽判失败
    assert decide_after_qa(None, 0, pass_score=7.5, max_retries=2) == "retry"
    assert decide_after_qa(None, 1, pass_score=7.5, max_retries=2) == "retry"
    assert decide_after_qa(None, 2, pass_score=7.5, max_retries=2) == "failed"


def test_low_score_retries_then_fails():
    assert decide_after_qa(6.0, 0, pass_score=7.5, max_retries=2) == "retry"
    assert decide_after_qa(6.0, 2, pass_score=7.5, max_retries=2) == "failed"


def test_pass_score_completes():
    assert decide_after_qa(7.5, 0, pass_score=7.5, max_retries=2) == "completed"
    assert decide_after_qa(9.0, 2, pass_score=7.5, max_retries=2) == "completed"


def test_none_score_never_completes():
    for retries in range(0, 6):
        assert decide_after_qa(None, retries, pass_score=7.5, max_retries=2) != "completed"
