import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from uuid import UUID

import psycopg
import yaml
from fastapi import FastAPI, Header, HTTPException
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.staticfiles import StaticFiles

from . import analysis_processor, analysis_queue, analysis_runs, auth, calendar, database, reminders, rooms
from .database import connect
from .errors import register_error_handlers

default_spec = Path(__file__).resolve().parent / "../../../docs/api/openapi.yaml"
spec_path = Path(os.environ.get("CORE_OPENAPI_FILE", str(default_spec))).resolve()


@asynccontextmanager
async def lifespan(_app):
    analysis_queue.register_processor(analysis_processor.process)
    analysis_queue.start_dispatcher()
    try:
        yield
    finally:
        analysis_queue.stop_dispatcher()


app = FastAPI(title="SmartSchedule Core API", docs_url=None, redoc_url=None, lifespan=lifespan)
register_error_handlers(app)
app.include_router(auth.router)
app.include_router(rooms.router)
app.include_router(analysis_runs.router)
app.include_router(reminders.router)
app.include_router(calendar.router)
app.mount("/swagger-ui", StaticFiles(directory=spec_path.parent / "swagger-ui"), name="swagger-ui")


@app.get("/docs", include_in_schema=False)
def documentation():
    return get_swagger_ui_html(
        openapi_url="/openapi.json", title="SmartSchedule Core · Swagger UI",
        swagger_js_url="/swagger-ui/swagger-ui-bundle.js", swagger_css_url="/swagger-ui/swagger-ui.css",
        swagger_favicon_url="data:,",
    )


@app.get("/health", include_in_schema=False)
def health():
    try:
        with connect() as connection:
            connection.execute("SELECT 1 FROM schema_migrations LIMIT 1")
        auth.signing_key()
    except (psycopg.Error, KeyError, RuntimeError):
        raise HTTPException(status_code=503, detail="Core DB hoặc migration chưa sẵn sàng.") from None
    return {"status": "ok", "database": "ready"}


@app.get("/internal/v1/groups/{group_id}/members/{user_id}", include_in_schema=False)
def notification_membership(
    group_id: UUID,
    user_id: UUID,
    key: Annotated[str | None, Header(alias="X-Internal-Api-Key")] = None,
):
    expected = os.environ.get("NOTIFICATION_INTERNAL_API_KEY", "")
    if not expected:
        raise HTTPException(503, "API nội bộ chưa được cấu hình.")
    if not key or not secrets.compare_digest(key.encode(), expected.encode()):
        raise HTTPException(401, "Khóa API nội bộ không hợp lệ.")
    with database.connect() as db:
        member = db.execute(
            "SELECT 1 FROM memberships WHERE group_id = %s AND user_id = %s",
            (group_id, user_id),
        ).fetchone()
    return {"member": member is not None}


def foundation_openapi():
    if app.openapi_schema is None:
        spec = yaml.safe_load(spec_path.read_text(encoding="utf-8"))
        implemented = {(route.path.removeprefix("/api/v1"), method.lower())
                       for route in app.routes if route.path.startswith("/api/v1/") for method in route.methods}
        spec["paths"] = {route: {method: operation for method, operation in operations.items()
                                 if (route, method) in implemented}
                         for route, operations in spec["paths"].items()
                         if any((route, method) in implemented for method in operations)}
        app.openapi_schema = spec
    return app.openapi_schema


app.openapi = foundation_openapi
