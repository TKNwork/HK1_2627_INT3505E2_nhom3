from fastapi import FastAPI, HTTPException

from analyzer import analyze_conversation
from schemas import AnalyzeRequest, AnalyzeResult, validate_pair

app = FastAPI(title="SmartSchedule AI Service")


@app.get("/health")
def health():
    return {"status": "ok", "service": "ai"}


@app.post("/internal/analyze", response_model=AnalyzeResult)
def analyze(request: AnalyzeRequest) -> AnalyzeResult:
    result = analyze_conversation(request)
    try:
        validate_pair(request, result)
    except ValueError as exc:
        raise HTTPException(
            status_code=500,
            detail={"code": "INVALID_AI_OUTPUT", "message": str(exc)},
        ) from exc
    return result
