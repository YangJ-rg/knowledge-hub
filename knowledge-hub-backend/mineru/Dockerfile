FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DEFAULT_TIMEOUT=300 \
    UV_HTTP_TIMEOUT=300 \
    UV_HTTP_RETRIES=10

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      curl \
      libgl1 \
      libglib2.0-0 \
      libgomp1 \
      fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

ARG PYPI_INDEX_URL=https://mirrors.aliyun.com/pypi/simple
ENV PIP_INDEX_URL=${PYPI_INDEX_URL} \
    UV_INDEX_URL=${PYPI_INDEX_URL}

RUN python -m pip install --upgrade pip \
    && pip install uv

RUN uv pip install --system -U "mineru[core]>=4,<5"

EXPOSE 8000

CMD ["mineru-api", "--host", "0.0.0.0", "--port", "8000"]
