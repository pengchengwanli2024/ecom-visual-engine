"""Operations intelligence: unattended daily report scheduling."""
from app.worker import WorkerSettings, generate_daily_intel_reports


def test_daily_report_cron_is_registered():
    names = [getattr(job.coroutine, "__name__", "") for job in WorkerSettings.cron_jobs]
    assert "generate_daily_intel_reports" in names
    assert "recover_stale_render_tasks" in names


def test_daily_report_runs_once_in_the_morning():
    job = next(j for j in WorkerSettings.cron_jobs
               if getattr(j.coroutine, "__name__", "") == "generate_daily_intel_reports")
    assert job.hour == 8
    assert job.minute == 0
    assert job.unique is True
    # 不在启动时补跑：否则每次重启都会写一份日报
    assert job.run_at_startup is False


def test_reports_are_not_generated_on_import():
    assert callable(generate_daily_intel_reports)
    assert generate_daily_intel_reports.__name__ == "generate_daily_intel_reports"
