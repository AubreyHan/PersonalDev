FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/src

WORKDIR /app

# 仅安装运行时必需依赖，不落盘任何业务状态
COPY pyproject.toml ./
RUN pip install --no-cache-dir \
    "paho-mqtt>=2.1.0" \
    "httpx>=0.27.0" \
    "Pillow>=11.0.0" \
    "PyYAML>=6.0.2"

COPY src ./src

RUN useradd -r -u 10001 agent
USER agent

ENTRYPOINT ["python", "-m", "main"]
