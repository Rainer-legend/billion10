#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export LC_ALL=C

fail() { printf '%s\n' "$*" >&2; exit 1; }
command -v docker >/dev/null || fail '需要先安装 Docker Engine 和 Docker Compose 插件。'
docker compose version >/dev/null || fail '需要 Docker Compose 插件。'
[[ -f VERSION && -f compose.yaml ]] || fail '请在解压后的完整部署包中运行。'
export B10_ARCH="${B10_ARCH:-$(docker version --format '{{.Server.Arch}}')}"
case "$B10_ARCH" in amd64|arm64) ;; *) fail '仅支持 Linux x86_64 和 ARM64 容器。' ;; esac
export B10_TAG="$(cat VERSION)-$B10_ARCH"
state=.billion10
action=${1:-start}
target=''
case "$action" in
  start|status|stop|logs|backup|user|revoke) ;;
  *) target="$action"; action=start ;;
esac

configure_site() {
  if [[ "$1" == local ]]; then
    export B10_SITE=localhost B10_ORIGIN=https://localhost:17443
    export B10_HTTP=127.0.0.1:17080 B10_HTTPS=127.0.0.1:17443
  else
    [[ ${#1} -le 253 && "$1" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] ||
      fail '请填写小写域名，不含协议、端口和路径。只在本机试用请填写 local。'
    export B10_SITE="$1" B10_ORIGIN="https://$1"
    export B10_HTTP=80 B10_HTTPS=443
  fi
}

load_images() {
  if docker image inspect "billion10-app:$B10_TAG" "billion10-gateway:$B10_TAG" >/dev/null 2>&1; then
    return
  fi
  echo "正在校验并导入 Linux/$B10_ARCH 离线镜像…"
  (cd images && sha256sum -c "$B10_ARCH.sha256")
  docker load -i "images/$B10_ARCH.tar"
}

password_hash() {
  local password repeat hash
  printf '请为 %s 设置密码（9 至 72 个可见 ASCII 字符，输入时隐藏） ' "$1" >&2
  IFS= read -rs password || fail '未输入密码。'
  printf '\n请再次输入密码 ' >&2
  IFS= read -rs repeat || fail '未确认密码。'
  printf '\n' >&2
  [[ "$password" == "$repeat" ]] || fail '两次密码不一致，请重新运行。'
  [[ "$password" =~ ^[[:graph:]]{9,72}$ ]] || fail '密码须为 9 至 72 个可见 ASCII 字符，不含空格。'
  hash=$(printf '%s' "$password" | docker run --rm -i --pull never --network none --platform "linux/$B10_ARCH" \
    "billion10-gateway:$B10_TAG" caddy hash-password) || fail '密码处理失败。'
  [[ "$hash" == '$2'* && ${#hash} -eq 60 ]] || fail '未能得到有效的密码哈希。'
  printf '%s %s\n' "$1" "$hash"
}

if [[ ! -e "$state" ]]; then
  [[ "$action" == start ]] || fail '请先运行 bash deploy.sh 初始化。'
  if [[ -z "$target" ]]; then
    printf '请输入已解析到本机的域名，直接回车仅在本机试运行 '
    IFS= read -r target || fail '未选择运行方式。'
    target=${target:-local}
  fi
  configure_site "$target"
  command -v curl >/dev/null || fail '需要 curl 检查 HTTPS 服务。'
  load_images
  if [[ "$target" == local ]]; then
    admin=$(cat initial-users)
    echo '本机模式使用预设的 admin 账号。'
  else
    echo '请为公网实例单独设置管理员密码。'
    admin=$(password_hash admin)
  fi
  project="billion10-$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"
  mkdir -m 700 "$state"
  printf '%s\n' "$admin" > "$state/users"
  printf '%s\n' "$target" > "$state/site"
  printf '%s\n' "$project" > "$state/project"
fi

[[ -s "$state/users" && -s "$state/site" && -s "$state/project" ]] || fail '原配置不完整，已停止，请检查 .billion10 目录。'
site=$(cat "$state/site")
project=$(cat "$state/project")
[[ "$project" =~ ^billion10-[a-f0-9]{12}$ ]] || fail '实例标识无效。'
[[ -z "$target" || "$target" == "$site" ]] || fail '已有实例绑定了其他地址，已保留现有配置。请在新目录中初始化独立实例。'
configure_site "$site"
compose() { docker compose -p "$project" -f compose.yaml "$@"; }

# 账号原件保留在权限为 0700 的配置目录中。仅把哈希副本以只读方式挂给无特权的应用容器。
publish_users() {
  local file
  mkdir -p "$state/auth"
  chmod 755 "$state/auth"
  file=$(mktemp "$state/auth/users.XXXXXX")
  cp "$state/users" "$file"
  chmod 644 "$file"
  mv "$file" "$state/auth/users"
}

check_gateway() {
  local port=443 status attempt
  local -a ca=()
  if [[ "$site" == local ]]; then
    port=17443
    ca=(--cacert "$state/local-ca.crt")
  fi
  for attempt in {1..45}; do
    if [[ "$site" == local && ! -s "$state/local-ca.crt" ]]; then
      compose exec -T gateway cat /data/caddy/pki/authorities/local/root.crt > "$state/local-ca.crt" 2>/dev/null || true
    fi
    status=$(curl --noproxy '*' --max-time 3 -s -o /dev/null -w '%{http_code}' \
      --resolve "$B10_SITE:$port:127.0.0.1" ${ca[@]+"${ca[@]}"} "$B10_ORIGIN/api/session") || true
    [[ "$status" == 401 ]] && return 0
    sleep 2
  done
  fail 'HTTPS 登录入口尚未通过检查。请用 bash deploy.sh logs 查看日志，并核对域名、端口与证书。'
}

case "$action" in
  start)
    command -v curl >/dev/null || fail '需要 curl 检查 HTTPS 服务。'
    if [[ -e "$state/initialized" ]] && ! docker volume inspect "${project}_archive" >/dev/null 2>&1; then
      fail '原数据卷不存在，已停止，防止误用空库。请检查 Docker 环境和备份。'
    fi
    load_images
    publish_users
    compose up -d --pull never --wait --wait-timeout 180
    touch "$state/initialized"
    check_gateway
    echo "应用和 HTTPS 登录入口已就绪。访问 $B10_ORIGIN/ ，管理员账号 admin。"
    if [[ "$site" == local ]]; then
      echo '本机模式使用独立测试证书，浏览器会提示证书未受信任。'
    fi
    ;;
  stop) compose stop ;;
  status) compose ps -a; echo "访问地址 $B10_ORIGIN/  数据卷 ${project}_archive" ;;
  logs) compose logs --tail 80 ;;
  backup)
    mkdir -p backups
    file=$(mktemp "backups/archive-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
    if compose exec -T app node server/backup.mjs > "$file" && [[ -s "$file" ]]; then
      mv "$file" "$file.sqlite"
      echo "已校验并保存快照 $PWD/$file.sqlite"
    else
      rm -f "$file"
      fail '备份失败，请确认服务已启动且磁盘空间充足。'
    fi
    ;;
  user|revoke)
    name=${2:-}
    [[ "$name" =~ ^[a-z][a-z0-9_-]{0,31}$ ]] || fail '账号用小写字母开头，可含小写字母、数字、下划线和短横线，最长 32 个字符。'
    if [[ "$action" == revoke ]]; then
      [[ "$name" != admin ]] || fail '不能移除管理员。'
      grep -q "^$name " "$state/users" || fail '没有此账号。'
    else
      entry=$(password_hash "$name")
    fi
    tmp=$(mktemp "$state/users.XXXXXX")
    awk -v name="$name" '$1 != name' "$state/users" > "$tmp"
    if [[ "$action" == user ]]; then printf '%s\n' "$entry" >> "$tmp"; fi
    mv "$tmp" "$state/users"
    publish_users
    echo "账号配置已更新。"
    ;;
esac
