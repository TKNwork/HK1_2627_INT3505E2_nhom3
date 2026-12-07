from fastapi import FastAPI, HTTPException

from analyzer import analyze_conversation
from schemas import AnalyzeRequest, AnalyzeResult, InvalidEvidenceError, validate_pair

app = FastAPI(title="SmartSchedule AI Service")


@app.get("/health")
def health():
    return {"status": "ok", "service": "ai"}


@app.post("/internal/analyze", response_model=AnalyzeResult)
def analyze(request: AnalyzeRequest) -> AnalyzeResult:
    try:
        result = analyze_conversation(request)
        validate_pair(request, result)
    except InvalidEvidenceError as exc:
        raise HTTPException(
            status_code=500,
            detail={"code": "INVALID_AI_OUTPUT", "message": str(exc)},
        ) from exc
    return result
