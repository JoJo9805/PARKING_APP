FROM node:24.15.0-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY src ./src
COPY tsconfig.json ./
RUN npm ci
RUN npm run build
USER node
CMD ["node", "dist/services/parking-service/src/main.js"]
