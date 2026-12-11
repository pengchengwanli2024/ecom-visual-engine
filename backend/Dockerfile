FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && addgroup --system app \
    && adduser --system --ingroup app app

ARG PIP_INDEX_URL=""
COPY pyproject.toml requirements.lock ./
RUN if [ -n "$PIP_INDEX_URL" ]; then \
        pip install --no-cache-dir -i "$PIP_INDEX_URL" -r requirements.lock; \
    else \
        pip install --no-cache-dir -r requirements.lock; \
    fi

COPY alembic.ini ./
COPY alembic ./alembic
COPY scripts ./scripts
COPY app ./app
RUN mkdir -p /app/data/uploads && chown -R app:app /app

USER app
EXPOSE 8000
