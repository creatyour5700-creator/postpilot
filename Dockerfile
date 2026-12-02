FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg python3 python3-pip fonts-noto-core fonts-noto-devanagari \
    && rm -rf /var/lib/apt/lists/*

RUN pip3 install --no-cache-dir --break-system-packages edge-tts

WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p data/media data/tmp data/fonts && \
    cp /usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf data/fonts/ 2>/dev/null || true && \
    cp /usr/share/fonts/truetype/noto/NotoSans-*.ttf data/fonts/ 2>/dev/null || true

ENV PORT=3000
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "server.js"]
