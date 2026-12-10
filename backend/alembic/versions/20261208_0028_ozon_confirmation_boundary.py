"""Reopen Ozon receipts that did not receive independent resolution."""

from alembic import op

revision = "20261208_0028"
down_revision = "20261208_0027"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE listing_release
        SET status = 'UNKNOWN', external_ref = '', rejection_reason = '', updated_at = now(),
            result_json = (
                result_json::jsonb || jsonb_build_object(
                    'ozon_submission_receipt', jsonb_build_object(
                        'status', status, 'reference', external_ref, 'reason', rejection_reason
                    ),
                    'ozon_receipt_reclassified', true
                )
            )::text
        WHERE platform = 'ozon' AND attempts > 0 AND (
            (status = 'CONFIRMED' AND NOT COALESCE(
                result_json::jsonb #>> '{resolution_evidence,identity,status}' = 'MATCHED'
                AND result_json::jsonb #>> '{resolution_evidence,identity,release_id}' = id
                AND result_json::jsonb #>> '{resolution_evidence,identity,preview_sha256}' = preview_sha256
                AND result_json::jsonb #>> '{resolution_evidence,identity,product_id}' = NULLIF(external_ref, '')
                AND NULLIF(result_json::jsonb #>> '{resolution_evidence,identity,source_sha256}', '') IS NOT NULL,
                false
            ))
            OR (
                status = 'REJECTED' AND result_json::jsonb ->> 'ozon_import_task_id' ~ '^[1-9][0-9]{0,19}$'
                AND result_json::jsonb #> '{resolution_evidence,failed_import}' IS NULL
            )
        )
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE listing_release
        SET status = result_json::jsonb #>> '{ozon_submission_receipt,status}',
            external_ref = result_json::jsonb #>> '{ozon_submission_receipt,reference}',
            rejection_reason = result_json::jsonb #>> '{ozon_submission_receipt,reason}',
            result_json = (result_json::jsonb - 'ozon_receipt_reclassified' - 'ozon_submission_receipt')::text,
            updated_at = now()
        WHERE status = 'UNKNOWN' AND platform = 'ozon'
            AND result_json::jsonb -> 'ozon_receipt_reclassified' = 'true'::jsonb
    """)
