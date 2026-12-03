from __future__ import annotations

import logging
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

import httpx

from config import CloudConfig

logger = logging.getLogger("edge.cloud")


@dataclass
class RetryItem:
    endpoint: str
    payload: dict[str, Any]
    attempts: int = 0
    next_attempt_ts: float = field(default_factory=time.monotonic)


class CloudClient:
    """
    无状态 Cloudflare Worker HTTPS 上报客户端：
    - 携带 Bearer Token 鉴权
    - 维护内存级指数退避重试队列（默认上限 50 条），专用于保护 print-job 等不可丢事件
    """

    def __init__(self, cfg: CloudConfig, http_client: httpx.Client | None = None) -> None:
        self.cfg = cfg
        self._client = http_client or httpx.Client(
            base_url=cfg.base_url,
            timeout=cfg.timeout_sec,
            headers={
                "Authorization": f"Bearer {cfg.api_token}",
                "Content-Type": "application/json",
                "User-Agent": "FilamentManager-EdgeAgent/1.0",
            },
        )
        self._owns_client = http_client is None
        self._lock = threading.Lock()
        self._retry_queue: deque[RetryItem] = deque(maxlen=max(1, cfg.max_retry_queue))

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    @property
    def pending_retries(self) -> int:
        with self._lock:
            return len(self._retry_queue)

    def _post(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]:
        resp = self._client.post(endpoint, json=payload)
        resp.raise_for_status()
        return resp.json() if resp.content else {"ok": True}

    def post_ams_snapshot(self, payload: dict[str, Any]) -> tuple[bool, str | None]:
        try:
            self._post("/api/ingest/ams-snapshot", payload)
            return True, None
        except Exception as exc:
            err = f"ams-snapshot 上报失败: {exc}"
            logger.warning(err)
            return False, err

    def post_heartbeat(self, payload: dict[str, Any]) -> tuple[bool, str | None]:
        try:
            self._post("/api/ingest/heartbeat", payload)
            return True, None
        except Exception as exc:
            err = f"heartbeat 上报失败: {exc}"
            logger.warning(err)
            return False, err

    def post_print_job(self, payload: dict[str, Any], enqueue_on_failure: bool = True) -> tuple[bool, str | None]:
        try:
            self._post("/api/ingest/print-job", payload)
            return True, None
        except Exception as exc:
            err = f"print-job 上报失败: {exc}"
            logger.warning(err)
            if enqueue_on_failure:
                self._enqueue("/api/ingest/print-job", payload)
            return False, err

    def post_filament_runout(
        self, payload: dict[str, Any], enqueue_on_failure: bool = True
    ) -> tuple[bool, str | None]:
        try:
            self._post("/api/ingest/filament-runout", payload)
            return True, None
        except Exception as exc:
            err = f"filament-runout 上报失败: {exc}"
            logger.warning(err)
            if enqueue_on_failure:
                self._enqueue("/api/ingest/filament-runout", payload)
            return False, err

    def _enqueue(self, endpoint: str, payload: dict[str, Any]) -> None:
        with self._lock:
            self._retry_queue.append(
                RetryItem(
                    endpoint=endpoint,
                    payload=payload,
                    attempts=1,
                    next_attempt_ts=time.monotonic() + 2.0,
                )
            )
            logger.info("事件已加入内存重试队列 (当前积压: %d)", len(self._retry_queue))

    def flush_retries(self, now: float | None = None) -> int:
        """尝试重发到期事件，返回本次成功发送条数。"""
        current = now if now is not None else time.monotonic()
        sent = 0

        with self._lock:
            items = list(self._retry_queue)
            self._retry_queue.clear()

        requeue: list[RetryItem] = []
        for item in items:
            if item.next_attempt_ts > current:
                requeue.append(item)
                continue
            try:
                self._post(item.endpoint, item.payload)
                sent += 1
                logger.info("内存重试队列补发成功: %s (第 %d 次)", item.endpoint, item.attempts + 1)
            except Exception as exc:
                item.attempts += 1
                backoff = min(30.0, float(2 ** min(item.attempts, 5)))
                item.next_attempt_ts = current + backoff
                requeue.append(item)
                logger.warning("重试队列补发失败 (%s)，%.0fs 后重试", exc, backoff)

        if requeue:
            with self._lock:
                for r in requeue:
                    self._retry_queue.append(r)

        return sent
