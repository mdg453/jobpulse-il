FROM mcr.microsoft.com/playwright:v1.50.0-noble

WORKDIR /app

COPY package*.json ./
COPY backend/package*.json ./backend/
COPY frontend/package*.json ./frontend/
COPY shared ./shared

RUN npm ci && npm --prefix backend ci && npm --prefix frontend ci

COPY backend ./backend
COPY frontend ./frontend

RUN npm run build

ENV PORT=3001
ENV DATA_DIR=/app/data
ENV PLAYWRIGHT_HEADLESS=true

EXPOSE 3001

CMD ["npm", "run", "start"]
