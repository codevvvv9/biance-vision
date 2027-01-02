# ---------- 构建阶段：装依赖 + 编译前后端 ----------
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY server/package.json server/
COPY web/package.json web/
COPY shared/package.json shared/
COPY packages/shared-ui/package.json packages/shared-ui/
COPY packages/brand/package.json packages/brand/
COPY packages/platform-contracts/package.json packages/platform-contracts/
COPY website/package.json website/
RUN pnpm install --frozen-lockfile
COPY . .
# shared（Brooks 结构引擎）必须先构建：server 与 web 都消费其 dist 产物
RUN pnpm --filter biance-vision-brooks run build && pnpm --filter biance-vision-server run build && pnpm --filter biance-vision-web run build

# ---------- 运行阶段：只带生产依赖与构建产物，镜像尽量小 ----------
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY server/package.json server/
COPY web/package.json web/
COPY shared/package.json shared/
COPY packages/shared-ui/package.json packages/shared-ui/
COPY packages/brand/package.json packages/brand/
COPY packages/platform-contracts/package.json packages/platform-contracts/
COPY website/package.json website/
# shared 的运行时依赖（zod 等）也要装：/app/shared/dist 内的 import 从 shared/node_modules 解析
RUN pnpm --filter biance-vision-server --filter biance-vision-brooks install --frozen-lockfile --prod
# shared 源码/编译器不进镜像，只带 dist（server 经 workspace 软链消费）
COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/drizzle ./server/drizzle
# server 运行时资源：手册播种文档（playbookStore 按 dist 相对路径读 assets/playbooks/<id>.md）
COPY --from=build /app/server/assets ./server/assets
# 服务端通知文案单点（notify.ts 运行时 import 源码 JSON，缺 = 启动崩溃；image:ship-check 守卫）
COPY --from=build /app/packages/shared-ui/src/locales ./packages/shared-ui/src/locales
COPY --from=build /app/packages/brand ./packages/brand
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/web/dist-admin ./web/dist-admin
# 容器内必须监听 0.0.0.0，宿主/隧道才能访问到
ENV HOST=0.0.0.0 PORT=3200
EXPOSE 3200
CMD ["node", "server/dist/index.js"]
