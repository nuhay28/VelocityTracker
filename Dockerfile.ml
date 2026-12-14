FROM python:3.12-slim
WORKDIR /app

COPY requirements-ml.txt ./
RUN pip install --no-cache-dir -r requirements-ml.txt

COPY backend ./backend
COPY models ./models
COPY data/processed ./data/processed

EXPOSE 8001
CMD ["uvicorn", "backend.ml.eta_predictor:app", "--host", "0.0.0.0", "--port", "8001"]
