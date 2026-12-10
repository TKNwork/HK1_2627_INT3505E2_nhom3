"""Optional browser smoke: pip install playwright; playwright install chromium."""
import argparse
import json
import os

from playwright.sync_api import sync_playwright


def smoke(base):
    with sync_playwright() as playwright:
        with playwright.chromium.launch(executable_path=os.getenv("CHROME_PATH")) as browser:
            page = browser.new_page()
            page.goto(base + "/docs")
            login = page.locator('.opblock[id$="-createSession"]')
            login.locator(".opblock-summary").click()
            login.get_by_role("button", name="Try it out").click()
            login.locator("textarea").fill(json.dumps({
                "email": "owner@smartschedule.example.com", "password": os.environ["DEMO_PASSWORD"],
            }))
            with page.expect_response(lambda r: r.url.endswith("/api/v1/sessions") and r.request.method == "POST") as resp:
                login.get_by_role("button", name="Execute", exact=True).click()
            assert resp.value.status == 201 and resp.value.json()["tokenType"] == "Bearer"
            print("Swagger Execute POST /sessions -> 201, Bearer, refresh cookie")
            assert any(c["name"] == "refreshToken" and c["httpOnly"] for c in page.context.cookies())
            me = page.locator('.opblock[id$="-getMe"]')
            me.locator(".opblock-summary").click()
            me.get_by_role("button", name="Try it out").click()
            with page.expect_response(lambda r: r.url.endswith("/api/v1/me")) as resp:
                me.get_by_role("button", name="Execute", exact=True).click()
            error = resp.value.json()
            assert resp.value.status == 401 and set(error) == {"code", "message", "requestId"}
            print("Swagger Execute GET /me -> 401", error)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8080")
    smoke(parser.parse_args().base_url.rstrip("/"))
