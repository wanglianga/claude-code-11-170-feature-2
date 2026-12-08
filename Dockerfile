# 多站失物招领与保管交还 · 含 170-2 寄递查看的发布镜像
# 阶段 1：用 Node 22（与题设运行时同版本）零依赖构建 dist/，
#         build.mjs 会校验 170-1 柜台冻结资产与 170-2 承运样本的 SHA-256。
FROM node:22-slim AS build
WORKDIR /build
COPY build.mjs ./build.mjs
COPY src ./src
RUN node build.mjs

# 阶段 2：Python 3.12 仅用标准库运行静态服务（lab 延迟 + no-store + gzip + 承运延迟清单合并）。
FROM python:3.12-slim
WORKDIR /app
COPY --from=build /build/dist ./dist
COPY serve.py ./serve.py

EXPOSE 8000
# 容器内监听 0.0.0.0:8000；与本地 `python3 serve.py dist --host 0.0.0.0 --port 8000` 一致。
# 公众公告 http://localhost:8000/ ；寄递查看 http://localhost:8000/tracking.html ；柜台 http://localhost:8000/clerk.html
CMD ["python", "serve.py", "dist", "--host", "0.0.0.0", "--port", "8000"]
