from fastapi import FastAPI

from analyzer import analyze_conversation
from schemas import AnalyzeRequest, AnalyzeResult

app = FastAPI(title="SmartSchedule AI Service")


@app.get("/health")
def health():
    return {"status": "ok", "service": "ai"}


@app.post("/internal/analyze", response_model=AnalyzeResult)
def analyze(request: AnalyzeRequest) -> AnalyzeResult:
    return analyze_conversation(request)
