from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

ENV_PATTERN = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")


def _expand_env(value: Any) -> Any:
    if isinstance(value, str):
        return ENV_PATTERN.sub(lambda m: os.environ.get(m.group(1), ""), value)
    if isinstance(value, list):
        return [_expand_env(v) for v in value]
    if isinstance(value, dict):
        return {k: _expand_env(v) for k, v in value.items()}
    return value


@dataclass(frozen=True)
class CloudConfig:
    base_url: str
    api_token: str
    timeout_sec: float = 15.0
    max_retry_queue: int = 50


@dataclass(frozen=True)
class PrinterConfig:
    name: str
    model: str
    ip: str
    serial: str
    access_code: str
    mqtt_port: int = 8883
    ftps_enabled: bool = True
    ftps_port: int = 990


@dataclass(frozen=True)
class AgentConfig:
    cloud: CloudConfig
    printers: list[PrinterConfig] = field(default_factory=list)
    heartbeat_interval_sec: int = 30
    pushall_interval_sec: int = 300
    debug_dump_raw: bool = False


def load_config(config_path: str | Path | None = None) -> AgentConfig:
    """
    优先从 YAML 文件加载（支持 ${ENV_VAR} 占位展开）；
    若未提供配置文件路径，则支持从环境变量快速构建单台打印机配置。
    """
    if config_path:
        path = Path(config_path)
        if not path.is_file():
            raise FileNotFoundError(f"配置文件不存在: {path}")
        raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        data = _expand_env(raw)
        cloud_raw = data.get("cloud") or {}
        base_url = str(cloud_raw.get("base_url") or "").strip().rstrip("/")
        api_token = str(cloud_raw.get("api_token") or "").strip()
        if not base_url or not api_token:
            raise ValueError("cloud.base_url 与 cloud.api_token 不能为空")

        printers: list[PrinterConfig] = []
        for idx, p in enumerate(data.get("printers") or []):
            ip = str(p.get("ip") or "").strip()
            serial = str(p.get("serial") or "").strip()
            access_code = str(p.get("access_code") or "").strip()
            if not (ip and serial and access_code):
                raise ValueError(f"printers[{idx}] 缺少 ip / serial / access_code")
            printers.append(
                PrinterConfig(
                    name=str(p.get("name") or p.get("model") or "P3C").strip(),
                    model=str(p.get("model") or "P3C").strip(),
                    ip=ip,
                    serial=serial,
                    access_code=access_code,
                    mqtt_port=int(p.get("mqtt_port", 8883)),
                    ftps_enabled=bool(p.get("ftps_enabled", True)),
                    ftps_port=int(p.get("ftps_port", 990)),
                )
            )
        if not printers:
            raise ValueError("配置中至少需要定义 1 台打印机")

        raw_pushall = int(data.get("pushall_interval_sec", 300))
        pushall_interval = 0 if raw_pushall <= 0 else max(60, raw_pushall)

        return AgentConfig(
            cloud=CloudConfig(
                base_url=base_url,
                api_token=api_token,
                timeout_sec=float(cloud_raw.get("timeout_sec", 15.0)),
                max_retry_queue=int(cloud_raw.get("max_retry_queue", 50)),
            ),
            printers=printers,
            heartbeat_interval_sec=max(10, int(data.get("heartbeat_interval_sec", 30))),
            pushall_interval_sec=pushall_interval,
            debug_dump_raw=bool(data.get("debug_dump_raw", False))
            or os.environ.get("DEBUG_DUMP_RAW") == "1",
        )

    # 纯环境变量兜底（单台打印机极简启动）
    base_url = os.environ.get("CLOUD_BASE_URL", "").strip().rstrip("/")
    api_token = os.environ.get("INGEST_API_TOKEN", "").strip()
    ip = os.environ.get("BAMBU_IP", "").strip()
    serial = os.environ.get("BAMBU_SERIAL", "").strip()
    access_code = os.environ.get("BAMBU_ACCESS_CODE", "").strip()
    if not all([base_url, api_token, ip, serial, access_code]):
        raise ValueError(
            "未指定 config.yaml 时，需设置环境变量: CLOUD_BASE_URL, INGEST_API_TOKEN, "
            "BAMBU_IP, BAMBU_SERIAL, BAMBU_ACCESS_CODE"
        )

    raw_pushall_env = int(os.environ.get("PUSHALL_INTERVAL_SEC", "300"))
    pushall_interval_env = 0 if raw_pushall_env <= 0 else max(60, raw_pushall_env)

    return AgentConfig(
        cloud=CloudConfig(base_url=base_url, api_token=api_token),
        printers=[
            PrinterConfig(
                name=os.environ.get("BAMBU_NAME", "P3C").strip() or "P3C",
                model=os.environ.get("BAMBU_MODEL", "P3C").strip() or "P3C",
                ip=ip,
                serial=serial,
                access_code=access_code,
            )
        ],
        heartbeat_interval_sec=max(10, int(os.environ.get("HEARTBEAT_INTERVAL_SEC", "30"))),
        pushall_interval_sec=pushall_interval_env,
        debug_dump_raw=os.environ.get("DEBUG_DUMP_RAW") == "1",
    )
