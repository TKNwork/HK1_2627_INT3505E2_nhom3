FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py worker.py database.py migrate.py links.py telegram_bot.py ./
COPY send_test_message.py telegram_delivery.py ./
COPY migrations ./migrations
CMD ["sh", "-c", "python -m migrate && exec uvicorn main:app --host 0.0.0.0 --port 8003"]
