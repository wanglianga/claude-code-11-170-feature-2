#!/usr/bin/env python3
"""修订版发布静态服务。

在题目附件 lab.py 的语义之上构建：
  * 读取站点根目录 lab.json 的 delay_ms / headers 清单（同一套资产、同一份延迟配置）；
  * 全部响应 Cache-Control: no-store（配合空缓存冷开测量）；
  * 文本类资源在客户端声明 Accept-Encoding: gzip 时以 gzip 内容编码发送，
    使“脚本响应体压缩后字节”在浏览器 Resource Timing（encodedBodySize）中可直接读取。

用法：
  python3 serve.py [dist目录] [--host 127.0.0.1] [--port 0]
启动后打印一行服务地址，例如 http://127.0.0.1:51234
"""
import argparse
from contextlib import contextmanager
import gzip
import io
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading
import time

GZIP_SUFFIXES = {".js", ".html", ".css", ".txt", ".json", ".svg", ".xml"}


@contextmanager
def hosting(root, host="127.0.0.1", port=0):
    root = Path(root).resolve()
    manifest = json.loads((root / "lab.json").read_text(encoding="utf-8"))
    # 170-2 承运样本的延迟/头清单（carrier-lab.json 与题目 fixture 的 dist/lab.json 字节一致）。
    # 与 170-1 柜台资产的 lab.json 合并：同一静态服务同时承载两套冻结资产与承运样本。
    carrier_manifest_path = root / "carrier-lab.json"
    if carrier_manifest_path.is_file():
        carrier_manifest = json.loads(carrier_manifest_path.read_text(encoding="utf-8"))
        for key in ("delay_ms", "headers"):
            merged = dict(manifest.get(key, {}))
            merged.update(carrier_manifest.get(key, {}))
            manifest[key] = merged

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args):
            super().__init__(*args, directory=root)

        def log_message(self, fmt, *args):
            pass

        def guess_type(self, path):
            mime = super().guess_type(path)
            return mime + "; charset=utf-8" if mime == "text/plain" else mime

        def do_GET(self):
            delay = manifest.get("delay_ms", {}).get(self.path.split("?")[0], 0)
            if delay:
                time.sleep(delay / 1000)
            try:
                super().do_GET()
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                return

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            for name, value in manifest.get("headers", {}).get(self.path.split("?")[0], {}).items():
                self.send_header(name, value)
            super().end_headers()

        def send_head(self):
            # 目录解析到 index.html 后，文本资源按内容协商 gzip。
            path = self.translate_path(self.path)
            if os.path.isdir(path):
                path = os.path.join(path, "index.html")
            if (
                os.path.isfile(path)
                and Path(path).suffix in GZIP_SUFFIXES
                and "gzip" in self.headers.get("Accept-Encoding", "")
            ):
                body = gzip.compress(Path(path).read_bytes(), compresslevel=6)
                self.send_response(200)
                self.send_header("Content-type", self.guess_type(path))
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Vary", "Accept-Encoding")
                self.end_headers()
                return io.BytesIO(body)
            return super().send_head()

    with ThreadingHTTPServer((host, port), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://{host}:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("site", default="dist", nargs="?")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    with hosting(args.site, args.host, args.port) as url:
        print(url, flush=True)
        threading.Event().wait()
