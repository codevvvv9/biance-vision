#!/usr/bin/env bash
# DuckStrat VPS 发版脚本（在服务器的仓库检出里执行）：
#   git fetch origin --tags && git checkout v<版本> && bash deploy/vps/release.sh <版本>
# 例：bash deploy/vps/release.sh 0.29.0
#
# 设计要点：
# - 镜像来源的唯一真相源是 .env 的 BV_VERSION（GHCR tag 不带 v 前缀）。compose 文件由脚本显式列出，
#   不读 .env 的 COMPOSE_FILE：服务器上曾叠过一层按 digest 固定旧镜像的 release.override.yml，
#   不带 -f 的 `docker compose up -d` 会把线上回滚到旧版（2026-12-19 发现）。
# - 顺序：预检 → 清未用镜像 → 备份数据库 → 切 tag 与版本 → 拉镜像 → （可选）等无人在线 → 起栈
#   → migrate 退出码 → 健康与 Origin 冒烟 → 清旧镜像。起栈前任一步失败都不会动线上；
#   migrate 失败时 compose 不会替换旧容器。
# - RELEASE_WAIT_QUIET=<秒>（默认 120）：起栈前最多等这么久，直到没有在线 WS 连接；超时照常重启。
# - 回滚：把 .env 的 BV_VERSION 改回上一版，再执行 `bash deploy/vps/release.sh <上一版>`。
set -euo pipefail

VERSION="${1:?用法: bash deploy/vps/release.sh <版本号，如 0.29.0>}"
[[ "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "版本号应为 x.y.z（不带 v）: ${VERSION}" >&2; exit 2; }
TAG="v${VERSION}"
WAIT_QUIET="${RELEASE_WAIT_QUIET:-120}"

cd "$(dirname "$(readlink -f "$0")")/../.."
COMPOSE=(docker compose -f docker-compose.yml -f deploy/vps/compose.override.yml)
ORIGIN="$(grep -E '^WEBSITE_ORIGIN=' .env | cut -d= -f2-)"
ORIGIN="${ORIGIN:-https://duckstrat.com}"

step() { printf '\n== %s ==\n' "$*"; }
die() { echo "✖ $*" >&2; exit 1; }
# 最近一次 WS 事件里的在线人数（连接事件带「当前在线=N 个」，断开事件带「剩余在线=N 个」）
online_count() {
  docker logs --since 30m biance-vision-app 2>&1 \
    | grep -a 'tag":"ws"' | grep -a -E '客户端连接|客户端断开' | tail -1 \
    | grep -a -o -E '(当前在线|剩余在线)=\\"[0-9]+ 个' | grep -a -o -E '[0-9]+' | tail -1
}

step "1/8 预检（$(date -u +%F' '%T'Z')）"
git fetch -q origin --tags
git rev-parse -q --verify "refs/tags/${TAG}" > /dev/null || die "仓库里没有 tag ${TAG}"
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "工作区有未提交改动，先处理再发版"
echo "当前检出: $(git describe --tags --always)   目标: ${TAG}"
df -h / | tail -1
if grep -E '^COMPOSE_FILE=' .env | grep -v -E '^COMPOSE_FILE=docker-compose\.yml:deploy/vps/compose\.override\.yml$' > /dev/null; then
  echo "⚠ .env 的 COMPOSE_FILE 与本脚本使用的两个文件不一致（脚本已显式指定 -f，不受影响；建议按 deploy/vps/README.md §6 清理）："
  grep -E '^COMPOSE_FILE=' .env
fi
ONLINE="$(online_count || true)"
echo "当前在线 WS 连接: ${ONLINE:-未知}"

step "2/8 清理未使用镜像（为新的 research-py 镜像腾空间）"
docker image prune -a -f | tail -1
df -h / | tail -1

step "3/8 备份数据库"
mkdir -p backups
BACKUP="backups/biance-pre-${TAG}-$(date -u +%Y%m%dT%H%M%SZ).dump.gz"
docker exec biance-vision-postgres pg_dump -U postgres -d biance_vision -Fc | gzip > "${BACKUP}"
[ -s "${BACKUP}" ] || die "备份文件为空：${BACKUP}"
echo "备份: ${BACKUP}（$(stat -c %s "${BACKUP}") bytes）"

step "4/8 切到 ${TAG}，BV_VERSION=${VERSION}"
git checkout -q "${TAG}"
if grep -q -E '^BV_VERSION=' .env; then
  sed -i -E "s/^BV_VERSION=.*/BV_VERSION=${VERSION}/" .env
else
  echo "BV_VERSION=${VERSION}" >> .env
fi
grep -E '^BV_VERSION=' .env

step "5/8 拉取镜像"
"${COMPOSE[@]}" pull app admin-api worker migrate website research-py 2>&1 | grep -v -E '^\s*$' | tail -8
IMAGES="$("${COMPOSE[@]}" config --images | sort | tr '\n' ' ')"
echo "compose 解析到的镜像: ${IMAGES}"
for image in biance-vision biance-vision-website biance-vision-research-py; do
  printf '%s' "${IMAGES}" | grep -q "ghcr.io/codevvvv9/${image}:${VERSION}" \
    || die "compose 没有解析到 ${image}:${VERSION}（检查覆盖层是否按 BV_VERSION 取镜像）"
done

step "6/8 等待无人在线的空档（最多 ${WAIT_QUIET}s）"
WAITED=0
while [ "${WAITED}" -lt "${WAIT_QUIET}" ]; do
  ONLINE="$(online_count || true)"
  [ "${ONLINE:-1}" = "0" ] && break
  sleep 20
  WAITED=$((WAITED + 20))
done
ONLINE="$(online_count || true)"
echo "在线 WS 连接: ${ONLINE:-未知}（已等 ${WAITED}s）"

step "7/8 起栈（migrate 容器先跑迁移）"
"${COMPOSE[@]}" up -d 2>&1 | tail -12
for _ in $(seq 1 20); do
  [ "$(docker inspect --format '{{.State.Status}}' biance-vision-migrate 2> /dev/null || true)" = "exited" ] && break
  sleep 3
done
MIGRATE="$(docker inspect --format '{{.State.ExitCode}}' biance-vision-migrate 2> /dev/null || echo missing)"
echo "migrate 退出码: ${MIGRATE}"
if [ "${MIGRATE}" != "0" ]; then
  docker logs --tail 40 biance-vision-migrate 2>&1 || true
  die "migrate 失败，旧容器未被替换。回滚：把 .env 的 BV_VERSION 改回上一版后重新执行本脚本"
fi
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | sort

step "8/8 健康检查与 Origin 写冒烟"
CODE=""
for _ in $(seq 1 24); do
  CODE="$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3200/api/health || true)"
  [ "${CODE}" = "200" ] && break
  sleep 5
done
[ "${CODE}" = "200" ] || die "本机 /api/health 未就绪（HTTP ${CODE:-无响应}）"
echo "本机 health: $(curl -s -m 10 http://127.0.0.1:3200/api/health)"
PUBLIC="$(curl -s -m 15 -o /dev/null -w '%{http_code}' "${ORIGIN}/api/health" || true)"
echo "公网 health: ${PUBLIC}"
ORIGIN_CODE="$(curl -s -m 15 -o /dev/null -w '%{http_code}' -X POST "${ORIGIN}/api/auth/login" \
  -H 'Content-Type: application/json' -H "Origin: ${ORIGIN}" -d '{}' || true)"
echo "Origin 写冒烟（登录空请求体，期望非 403）: ${ORIGIN_CODE}"
[ "${ORIGIN_CODE}" != "403" ] || die "来源守卫拒绝了同源写请求（403），见 deploy/vps/README.md §2.1"
[ "${PUBLIC}" = "200" ] || echo "⚠ 公网 health 返回 ${PUBLIC}，请检查 Caddy 与 DNS"

step "收尾：清理旧镜像"
docker image prune -a -f | tail -1
df -h / | tail -1
echo "完成：${TAG} 已上线（$(date -u +%F' '%T'Z')）"
