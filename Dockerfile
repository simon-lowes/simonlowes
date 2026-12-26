# Builds the site and serves it with nginx. Dokploy: Settings > Build > Builder "Dockerfile".
# scripts/check-container.sh tests the result; CI runs it on every pull request.
#
# Astro raises its Node floor in patch releases. Dependabot moves this version along, and
# CI builds this file, so a version that is too old fails there and not on the server.
FROM node:22.24.0-slim AS build
WORKDIR /app
ENV HUSKY=0 ASTRO_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY astro.config.mjs tsconfig.json ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM nginx:1.31-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
RUN rm -rf /usr/share/nginx/html/*
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
