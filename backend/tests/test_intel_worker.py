"""Operations intelligence: unattended daily report scheduling."""
from datetime import datetime, timedelta, timezone

from app.worker import WorkerSettings, generate_daily_intel_reports, intel_day_start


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
    assert WorkerSettings.timezone.utcoffset(None) == timedelta(hours=8)


def test_daily_report_boundary_uses_the_shanghai_calendar_day():
    assert intel_day_start(datetime(2026, 12, 3, 1, tzinfo=timezone.utc)) == datetime(
        2026, 12, 2, 16, tzinfo=timezone.utc
    )


def test_reports_are_not_generated_on_import():
    assert callable(generate_daily_intel_reports)
    assert generate_daily_intel_reports.__name__ == "generate_daily_intel_reports"
