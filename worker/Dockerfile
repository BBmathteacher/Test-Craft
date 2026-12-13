# TEST CRAFT 採点ワーカー（Cloud Run ジョブ用）
# ビルドはリポジトリの最上位で行う：docker build -f worker/Dockerfile -t grader .
# 認証は実行環境に接続したサービスアカウント（ADC）を使い、鍵ファイルを作らない・イメージに入れない。
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /srv
COPY worker/package.json worker/package.json
RUN cd worker && npm install --omit=dev --no-audit --no-fund && npm cache clean --force
# 採点に必要なコードだけを入れる（画面・テスト・資料は入れない）
COPY app/core app/core
COPY app/data app/data
COPY worker/grader.mjs worker/admin-backend.mjs worker/
RUN printf '{"type":"module"}' > package.json
USER node
ENTRYPOINT ["node", "worker/grader.mjs"]
CMD ["--once"]
