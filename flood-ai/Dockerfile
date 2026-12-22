FROM python:3.13-slim
WORKDIR /app
# rasterio needs libexpat, which the slim image leaves out
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# Keep the model (1.3 GB) in the image, so the server starts without downloading it.
ENV HF_HOME=/app/hf
COPY model.py pictures.py app.py ./
RUN python -c "import model; from huggingface_hub import hf_hub_download as d; d(model.REPO, model.CHECKPOINT, revision=model.REVISION)" \
 && useradd -m runner && chown -R runner /app
USER runner
ENV HF_HUB_OFFLINE=1
EXPOSE 7860
CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-7860}"]
