#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export COPYFILE_DISABLE=1
version=$(date -u +%Y%m%d-%H%M%S)
work=$(mktemp -d "${TMPDIR:-/tmp}/billion10-build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
ctx="$work/context"
release="$work/billion10-cloud"
out="$PWD/releases/billion10-cloud-linux-$version.tar.gz"
mkdir -p "$ctx/server" "$release/images" releases

# 只用明确列出的构建产物，工作目录和数据文件不会交给 Docker。
npm run build
cp -R dist "$ctx/"
cp server/{index,auth,db,db-git-sync,sources,sync,scheduler}.mjs deploy/cloud/backup.mjs "$ctx/server/"
cp -R server/login "$ctx/server/"
cp server/initial-users "$release/"
cp deploy/cloud/{Caddyfile,Dockerfile} "$ctx/"
cp deploy/cloud/{deploy.sh,compose.yaml,README.md} "$release/"
printf '%s\n' "$version" > "$release/VERSION"

# 服务端运行依赖沿用项目锁文件中的版本和完整性校验。
node -e "const {cheerio,bcryptjs}=require('./package.json').dependencies; console.log(JSON.stringify({private:true,dependencies:{cheerio,bcryptjs}}))" > "$ctx/package.json"
cp package-lock.json "$ctx/"
(cd "$ctx" && npm ci --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund)
for arch in amd64 arm64; do
  tag="$version-$arch"
  for service in app gateway; do
    docker buildx build --platform "linux/$arch" --load --target "$service" \
      -t "billion10-$service:$tag" "$ctx"
  done
  (cd "$release/images"
   docker image save -o "$arch.tar" "billion10-app:$tag" "billion10-gateway:$tag"
   shasum -a 256 "$arch.tar" > "$arch.sha256")
done
tar -C "$work" -czf "$work/release.tar.gz" billion10-cloud
mv "$work/release.tar.gz" "$out"
(cd releases && shasum -a 256 "$(basename "$out")" > "$(basename "$out").sha256")
echo "已生成 $out"
