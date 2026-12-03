from __future__ import annotations

import argparse
import logging
import os
import signal
import sys
import threading

from cloud_client import CloudClient
from config import load_config
from mqtt_worker import PrinterMqttWorker


def setup_logging() -> None:
    level = os.environ.get("LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
        stream=sys.stdout,
    )


def main() -> None:
    setup_logging()
    parser = argparse.ArgumentParser(description="FilamentManager ESXi 无状态边缘采集端")
    parser.add_argument(
        "--config",
        default=os.environ.get("AGENT_CONFIG_PATH") or None,
        help="config.yaml 路径（未指定时回退环境变量单机模式）",
    )
    args = parser.parse_args()

    cfg = load_config(args.config)
    cloud = CloudClient(cfg.cloud)
    workers = [
        PrinterMqttWorker(
            printer=p,
            cloud=cloud,
            heartbeat_interval_sec=cfg.heartbeat_interval_sec,
            pushall_interval_sec=cfg.pushall_interval_sec,
            debug_dump_raw=cfg.debug_dump_raw,
        )
        for p in cfg.printers
    ]

    stop_event = threading.Event()

    def _handle_signal(signum: int, _frame: object) -> None:
        logging.getLogger("edge.main").info("收到退出信号 (%s)，正在优雅关闭...", signum)
        stop_event.set()

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    logging.getLogger("edge.main").info(
        "启动 FilamentManager 无状态边缘采集端，共监控 %d 台打印机 -> %s",
        len(workers),
        cfg.cloud.base_url,
    )
    for w in workers:
        w.start()

    try:
        while not stop_event.wait(1.0):
            pass
    finally:
        for w in workers:
            w.stop()
        cloud.close()
        logging.getLogger("edge.main").info("边缘采集端已退出。")


if __name__ == "__main__":
    main()
