import psycopg
from fastapi import FastAPI, HTTPException
from redis.exceptions import RedisError

from links import router
from worker import check_dependencies

app = FastAPI(title="SmartSchedule Notification Service")
app.include_router(router)


@app.get("/health")
def health():
    try:
        check_dependencies()
    except (psycopg.Error, RedisError, KeyError):
        raise HTTPException(status_code=503, detail="Notification DB hoặc Redis chưa sẵn sàng.") from None
    return {"status": "ok", "database": "ready", "redis": "ready"}
