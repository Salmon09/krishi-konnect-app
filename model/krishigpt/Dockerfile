# Hugging Face Spaces (Docker, free CPU) or any container host.
# Put sft_best.pt in out/ and krishi_tok.model in data/ before building.
FROM python:3.11-slim
WORKDIR /app
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir fastapi "uvicorn[standard]" sentencepiece numpy
COPY model.py prepare_data.py chat.py serve.py ./
COPY out/sft_best.pt out/sft_best.pt
COPY data/krishi_tok.model data/krishi_tok.model
ENV KRISHIGPT_CKPT=out/sft_best.pt KRISHIGPT_TOK=data/krishi_tok.model
EXPOSE 7860
CMD ["uvicorn", "serve:app", "--host", "0.0.0.0", "--port", "7860"]
