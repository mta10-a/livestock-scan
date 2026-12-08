FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=3000 \
    FLASK_URL=http://127.0.0.1:5000 \
    DATA_DIR=/data

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      python3 \
      python3-pip \
      libgl1 \
      libegl1 \
      libgles2 \
      libglib2.0-0 \
      libsm6 \
      libxext6 \
      libxrender1 \
      libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN python3 -m pip install --break-system-packages -r requirements.txt

COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --omit=dev

COPY . .
RUN chmod +x docker-start.sh \
    && sed -i 's/\r$//' docker-start.sh \
    && mkdir -p /data

EXPOSE 3000

CMD ["./docker-start.sh"]
