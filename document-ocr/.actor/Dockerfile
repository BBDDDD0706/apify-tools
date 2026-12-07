# Debian + Tesseract 5 (Apache-2.0) + Poppler CLI tools (run as separate programs).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      poppler-utils tesseract-ocr \
      tesseract-ocr-eng tesseract-ocr-kor tesseract-ocr-jpn tesseract-ocr-chi-sim tesseract-ocr-chi-tra \
      tesseract-ocr-deu tesseract-ocr-fra tesseract-ocr-spa tesseract-ocr-por tesseract-ocr-ita \
      tesseract-ocr-nld tesseract-ocr-pol tesseract-ocr-rus tesseract-ocr-ukr tesseract-ocr-tur \
      tesseract-ocr-vie tesseract-ocr-ind tesseract-ocr-ara tesseract-ocr-hin \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /usr/src/app
COPY package*.json ./
RUN npm --quiet set progress=false && npm ci --omit=dev --omit=optional && rm -rf ~/.npm
COPY . ./
RUN chown -R node:node /usr/src/app
USER node
ENV OMP_THREAD_LIMIT=1
CMD ["node", "src/main.js"]
