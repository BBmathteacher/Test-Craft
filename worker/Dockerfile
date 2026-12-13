# TEST CRAFT 採点ワーカー（Cloud Run ジョブ用）
# ビルドはリポジトリの最上位で行う：docker build -f worker/Dockerfile -t grader .
# 認証は実行環境に接続したサービスアカウント（ADC）を使い、鍵ファイルを作らない・イメージに入れない。
# 基本イメージ（Node.js 公式）。Docker Hub の取得制限に当たる環境では、同じ公式イメージの複製を指定できる：
#   --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:22-slim
ARG NODE_IMAGE=node:22-slim
FROM ${NODE_IMAGE}
ENV NODE_ENV=production
WORKDIR /srv
COPY worker/package.json worker/package.json
# 社内プロキシ等の証明書が必要なビルド環境だけ、ビルド時の秘密（--secret id=ca,src=...）で渡す。イメージには残らない
RUN --mount=type=secret,id=ca,required=false cd worker \
  && if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
  && npm install --omit=dev --no-audit --no-fund && npm cache clean --force
# 採点に必要なコードだけを入れる（画面・テスト・資料は入れない）
COPY app/core app/core
COPY app/data app/data
COPY worker/grader.mjs worker/admin-backend.mjs worker/
RUN printf '{"type":"module"}' > package.json
USER node
ENTRYPOINT ["node", "worker/grader.mjs"]
CMD ["--once"]
