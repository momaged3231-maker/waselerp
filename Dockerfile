# WaselERP API — production image (NestJS modular monolith)
# Build:  docker build -t wasel-api .
# Run:    docker run -p 4000:4000 -e DATABASE_URL=... -e FRONTEND_URL=... wasel-api
FROM node:22-alpine AS build
WORKDIR /app
COPY apps/api/package*.json ./apps/api/
RUN cd apps/api && npm ci
COPY apps/api ./apps/api
RUN cd apps/api && npx nest build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/api/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./dist
COPY apps/api/package.json ./package.json
EXPOSE 4000
CMD ["node", "dist/main.js"]
