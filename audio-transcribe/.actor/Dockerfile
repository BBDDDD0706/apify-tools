# Python + ffmpeg + faster-whisper (MIT). Whisper model weights (MIT, Systran CTranslate2 conversions)
# are baked into the image at build time, so runs never call any outside service.
FROM apify/actor-python:3.12
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV HF_HOME=/opt/hf HF_HUB_DISABLE_TELEMETRY=1
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
 && python -c "from faster_whisper import download_model as d; [d(m) for m in ('base', 'small')]" \
 && chmod -R a+rX /opt/hf
ENV HF_HUB_OFFLINE=1
COPY . ./
USER myuser
CMD ["python", "-m", "src"]
