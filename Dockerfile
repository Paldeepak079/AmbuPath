FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install --global pnpm@10.33.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-workspace
COPY . .
RUN pnpm build && mkdir -p .data && chown node:node .data
USER node
EXPOSE 4173
CMD ["pnpm","start"]
