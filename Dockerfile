FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
# ffmpeg converte o áudio gravado no navegador (WebM) para mensagem de voz do WhatsApp (OGG/Opus)
RUN apk add --no-cache ffmpeg
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY db ./db
COPY public ./public
USER node
EXPOSE 3100
CMD ["node", "dist/index.js"]
