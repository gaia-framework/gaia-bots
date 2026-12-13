FROM node:24.22.1-alpine AS dependencies
WORKDIR /app

RUN apk add --no-cache python3 make g++

COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn ./.yarn

RUN node .yarn/releases/yarn-4.12.0.cjs install --immutable

FROM dependencies AS builder
COPY . .

RUN node .yarn/releases/yarn-4.12.0.cjs build

FROM dependencies AS production-dependencies
RUN YARN_ENABLE_IMMUTABLE_INSTALLS=true node .yarn/releases/yarn-4.12.0.cjs workspaces focus --all --production

FROM node:24.22.1-alpine

LABEL org.opencontainers.image.title="GAIA Bots" \
      org.opencontainers.image.description="Discord, Slack, and Telegram clients for GAIA Framework" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

RUN apk add --no-cache ffmpeg

# Keep public metadata readable by the node user even with a 077 checkout.
COPY --chmod=0444 package.json LICENSE ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=builder /app/build ./build

RUN mkdir -p /app/logs && chown node:node /app/logs
ENV NODE_ENV=production
USER node

CMD ["node", "build/index.js"]
