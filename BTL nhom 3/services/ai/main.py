from fastapi import FastAPI

app = FastAPI(title="SmartSchedule AI Service")


@app.get("/health")
def health():
    return {"status": "ok", "service": "ai"}
