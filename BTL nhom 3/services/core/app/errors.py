import logging
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

logger = logging.getLogger(__name__)


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status = status
        self.code = code
        self.message = message


def invalid_input(message="Dữ liệu đầu vào không hợp lệ."):
    return ApiError(422, "VALIDATION_ERROR", message)


def not_found(message):
    return ApiError(404, "NOT_FOUND", message)


def forbidden(message):
    return ApiError(403, "FORBIDDEN", message)


def error_response(error, request):
    request_id = str(uuid4())
    logger.warning("requestId=%s method=%s path=%s status=%s code=%s",
                   request_id, request.method, request.url.path, error.status, error.code)
    return JSONResponse(
        status_code=error.status,
        content={"code": error.code, "message": error.message, "requestId": request_id},
    )


def register_error_handlers(app: FastAPI):
    @app.exception_handler(ApiError)
    async def api_error(request: Request, error: ApiError):
        return error_response(error, request)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError):
        logger.warning(
            "validation_failed method=%s path=%s errors=%s",
            request.method,
            request.url.path,
            [
                (".".join(str(p) for p in item.get("loc", ())), item.get("type"))
                for item in error.errors()
            ],
        )
        if any(item["loc"][0] == "query" for item in error.errors()):
            return error_response(ApiError(400, "INVALID_QUERY", "Tham số truy vấn không hợp lệ."), request)
        return error_response(invalid_input(), request)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, error: HTTPException):
        codes = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED", 503: "SERVICE_UNAVAILABLE"}
        response = error_response(ApiError(error.status_code, codes.get(error.status_code, "HTTP_ERROR"), str(error.detail)), request)
        response.headers.update(error.headers or {})
        return response

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, error: Exception):
        response = error_response(ApiError(500, "INTERNAL_ERROR", "Core gặp lỗi khi xử lý yêu cầu."), request)
        logger.error("Request failed (%s on %s)", type(error).__name__, request.url.path)
        return response
