"""Run the week 13 API checks on an isolated local database via Gateway."""

import argparse
import json
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import UUID, uuid4


def smoke(base_url, password, *, include_week14=False):
    def request(method, path, expected, *, token=None, body=None, code=None, cookie=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if cookie:
            headers["Cookie"] = f"refreshToken={cookie}"
        try:
            response = urlopen(Request(base_url + path, data, headers, method=method), timeout=10)
        except HTTPError as error:
            response = error
        with response:
            raw = response.read()
            payload = json.loads(raw) if raw else None
            statuses = expected if isinstance(expected, (tuple, dict)) else (expected,)
            assert response.status in statuses, f"{method} {path}: expected {expected}, got {response.status}"
            if isinstance(expected, dict):
                code = expected[response.status]
            if code:
                assert set(payload) == {"code", "message", "requestId"} and payload["code"] == code
                UUID(payload["requestId"])
            return payload, response.headers

    def cookie_value(headers):
        cookie = headers.get("Set-Cookie", "")
        return cookie.split(";", 1)[0].split("=", 1)[1] if "=" in cookie else ""

    def login(account):
        email = f"{account}@smartschedule.example.com"
        payload, headers = request("POST", "/api/v1/sessions", 201, body={"email": email, "password": password})
        assert set(payload) == {"accessToken", "tokenType", "expiresIn", "user"}
        assert payload["tokenType"] == "Bearer" and payload["expiresIn"] > 0
        assert set(payload["user"]) == {"id", "displayName", "email", "systemRole", "status"}
        assert payload["user"]["email"] == email
        cookie = headers.get("Set-Cookie", "")
        assert cookie.startswith("refreshToken=") and "HttpOnly" in cookie
        return payload["accessToken"], str(UUID(payload["user"]["id"]))

    email = f"smoke-{uuid4()}@smartschedule.example.com"
    registered, _ = request(
        "POST", "/api/v1/users", 201,
        body={"displayName": "Smoke User", "email": email, "password": password},
    )
    assert set(registered) == {"id", "displayName", "email", "systemRole", "status"}
    assert registered["email"] == email and registered["systemRole"] == "user" and registered["status"] == "active"
    request("POST", "/api/v1/users", 409, body={"displayName": "Dup", "email": email, "password": password}, code="CONFLICT")
    request("POST", "/api/v1/users", 422, body={"displayName": "", "email": "bad", "password": ""}, code="VALIDATION_ERROR")

    smoke_login, smoke_headers = request("POST", "/api/v1/sessions", 201, body={"email": email, "password": password})
    old_refresh = cookie_value(smoke_headers)
    assert old_refresh
    with ThreadPoolExecutor(max_workers=2) as executor:
        refreshes = [
            executor.submit(request, "POST", "/api/v1/sessions/refresh", {200: None, 401: "UNAUTHENTICATED"}, cookie=old_refresh)
            for _ in range(2)
        ]
        refresh_results = [future.result() for future in refreshes]
    successes = [(payload, headers) for payload, headers in refresh_results if "accessToken" in payload]
    failures = [payload for payload, _ in refresh_results if payload.get("code") == "UNAUTHENTICATED"]
    assert len(successes) == len(failures) == 1
    refreshed, ref_headers = successes[0]
    new_refresh = cookie_value(ref_headers)
    assert new_refresh and new_refresh != old_refresh and "HttpOnly" in ref_headers["Set-Cookie"]
    assert refreshed["user"]["id"] == registered["id"]
    assert refreshed["accessToken"] != smoke_login["accessToken"]
    refreshed_again, ref_headers_2 = request("POST", "/api/v1/sessions/refresh", 200, cookie=new_refresh)
    rotated_refresh = cookie_value(ref_headers_2)
    assert refreshed_again["accessToken"] != refreshed["accessToken"] and rotated_refresh != new_refresh
    request("POST", "/api/v1/sessions/refresh", 401, cookie=old_refresh, code="UNAUTHENTICATED")
    request("POST", "/api/v1/sessions/refresh", 401, cookie=new_refresh, code="UNAUTHENTICATED")
    request("POST", "/api/v1/sessions/refresh", 401, code="UNAUTHENTICATED")
    _, del_headers = request("DELETE", "/api/v1/sessions/current", 204, cookie=rotated_refresh)
    assert "Max-Age=0" in del_headers.get("Set-Cookie", "")
    request("GET", "/api/v1/me", 401, token=refreshed_again["accessToken"], code="UNAUTHENTICATED")
    request("DELETE", "/api/v1/sessions/current", 401, cookie=rotated_refresh, code="UNAUTHENTICATED")
    print("PASS #14, #16, #17: registration, concurrent refresh 200/401, rotation and logout")

    owner, owner_id = login("owner")
    me, _ = request("GET", "/api/v1/me", 200, token=owner)
    assert me["id"] == owner_id and me["email"] == "owner@smartschedule.example.com"
    request("GET", "/api/v1/me", 401, code="UNAUTHENTICATED")
    request("GET", "/api/v1/me", 401, token="invalid-token", code="UNAUTHENTICATED")
    print("PASS #15: current account 200 and missing or invalid token 401")
    member, member_id = login("member")
    outsider, outsider_id = login("outsider")
    group, _ = request("POST", "/api/v1/groups", 201, token=owner, body={"name": f"Smoke {uuid4()}"})
    assert set(group) == {"id", "name", "myRole", "inviteCode"} and group["myRole"] == "owner"
    group_id = str(UUID(group["id"]))
    memberships = f"/api/v1/groups/{group_id}/memberships"
    messages = f"/api/v1/groups/{group_id}/messages"

    # Submit two concurrent requests to verify the DB constraint under contention.
    def add_member():
        return request("POST", memberships, (201, 409), token=owner, body={"userId": member_id})[0]

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = [future.result() for future in (executor.submit(add_member), executor.submit(add_member))]
    created = [result for result in results if result.get("role") == "member"]
    assert len(created) == 1
    assert sum(result.get("code") == "CONFLICT" for result in results) == 1
    membership = created[0]
    assert set(membership) == {"id", "groupId", "userId", "role", "joinedAt"}
    assert membership["groupId"] == group_id and membership["userId"] == member_id and membership["role"] == "member"
    UUID(membership["id"])
    datetime.fromisoformat(membership["joinedAt"])

    request("POST", memberships, 409, token=owner, body={"userId": member_id}, code="CONFLICT")
    request("POST", memberships, 403, token=member, body={"userId": outsider_id}, code="FORBIDDEN")
    request("POST", memberships, 422, token=owner, body={"userId": "invalid"}, code="VALIDATION_ERROR")
    request("POST", memberships, 404, token=owner, body={"userId": str(uuid4())}, code="NOT_FOUND")
    member_groups, _ = request("GET", "/api/v1/me/groups?limit=1", 200, token=member)
    assert any(item["id"] == group_id and item["myRole"] == "member" and "inviteCode" not in item for item in member_groups["items"])
    second_group, _ = request("POST", "/api/v1/groups", 201, token=member, body={"name": f"Smoke page {uuid4()}"})
    groups_p1, _ = request("GET", "/api/v1/me/groups?limit=1", 200, token=member)
    assert groups_p1["items"] == [second_group]
    assert groups_p1["nextCursor"]
    query = urlencode({"limit": 1, "cursor": groups_p1["nextCursor"]})
    groups_p2, _ = request("GET", f"/api/v1/me/groups?{query}", 200, token=member)
    assert groups_p2["items"] == [{"id": group_id, "name": group["name"], "myRole": "member"}]
    request("GET", "/api/v1/me/groups?limit=0", 400, token=member, code="INVALID_QUERY")
    request("GET", "/api/v1/me/groups?cursor=invalid", 400, token=member, code="INVALID_QUERY")
    owner_detail, _ = request("GET", f"/api/v1/groups/{group_id}", 200, token=owner)
    assert owner_detail == group
    member_detail, _ = request("GET", f"/api/v1/groups/{group_id}", 200, token=member)
    assert member_detail == {"id": group_id, "name": group["name"], "myRole": "member"}
    request("GET", f"/api/v1/groups/{group_id}", 403, token=outsider, code="FORBIDDEN")
    request("GET", f"/api/v1/groups/{uuid4()}", 404, token=owner, code="NOT_FOUND")
    relogin, _ = request("POST", "/api/v1/sessions", 201, body={"email": email, "password": password})
    invitee = relogin["accessToken"]
    invite = {"inviteCode": group["inviteCode"]}
    invitee_groups, _ = request("GET", "/api/v1/me/groups", 200, token=invitee)
    assert invitee_groups == {"items": [], "nextCursor": None}
    request("POST", "/api/v1/memberships", 401, body=invite, code="UNAUTHENTICATED")
    joined, _ = request("POST", "/api/v1/memberships", 201, token=invitee, body=invite)
    assert joined["groupId"] == group_id and joined["userId"] == registered["id"] and joined["role"] == "member"
    request("POST", "/api/v1/memberships", 409, token=invitee, body=invite, code="CONFLICT")
    request("POST", "/api/v1/memberships", 404, token=invitee, body={"inviteCode": "invalid-code"}, code="NOT_FOUND")
    invitee_groups, _ = request("GET", "/api/v1/me/groups", 200, token=invitee)
    assert invitee_groups == {"items": [member_detail], "nextCursor": None}
    print("PASS #18, #19, #20: invite join, group pagination and isolation, owner-only invite code")
    members_p1, _ = request("GET", f"{memberships}?limit=2", 200, token=member)
    assert len(members_p1["items"]) == 2 and all("displayName" in item for item in members_p1["items"])
    assert members_p1["nextCursor"] is not None
    members_p2, _ = request("GET", f"{memberships}?limit=2&cursor={members_p1['nextCursor']}", 200, token=owner)
    assert len(members_p2["items"]) == 1 and members_p2["items"][0]["userId"] == registered["id"]
    assert members_p2["nextCursor"] is None
    request("GET", memberships, 403, token=outsider, code="FORBIDDEN")
    request("GET", f"/api/v1/groups/{uuid4()}/memberships", 404, token=owner, code="NOT_FOUND")
    request("GET", f"{memberships}?limit=0", 400, token=owner, code="INVALID_QUERY")
    request("GET", f"{memberships}?cursor=invalid", 400, token=member, code="INVALID_QUERY")
    print("PASS #21: membership pagination, display names, access control and invalid query")
    request("GET", messages, 401, code="UNAUTHENTICATED")
    request("GET", messages, 403, token=outsider, code="FORBIDDEN")
    request("GET", f"{messages}?limit=0", 400, token=owner, code="INVALID_QUERY")

    first, _ = request("POST", messages, 201, token=member, body={"text": "Nhóm họp lúc 10h."})
    assert set(first) == {"id", "groupId", "senderType", "senderId", "text", "replyToId", "seq", "sentAt"}
    assert first["senderId"] == member_id and first["replyToId"] is None and first["senderType"] == "user"
    UUID(first["id"])
    datetime.fromisoformat(first["sentAt"])
    second, _ = request("POST", messages, 201, token=owner, body={"text": "Đã rõ.", "replyToId": first["id"]})
    assert second["seq"] == first["seq"] + 1 and second["replyToId"] == first["id"]
    request("POST", messages, 422, token=owner, body={"text": "Invalid", "replyToId": str(uuid4())}, code="VALIDATION_ERROR")
    page, _ = request("GET", f"{messages}?limit=1", 200, token=owner)
    assert page["items"] == [first] and page["nextCursor"]
    page, _ = request("GET", f"{messages}?limit=1&after={page['nextCursor']}", 200, token=member)
    assert page == {"items": [second], "nextCursor": None}
    print("PASS chat regression: add-member contention, send, reply, history pagination and outsider 403")

    spec, _ = request("GET", "/openapi.json", 200)
    week13_paths = {
        "/users", "/sessions", "/sessions/refresh", "/sessions/current", "/me",
        "/groups", "/memberships", "/me/groups", "/groups/{groupId}",
        "/groups/{groupId}/memberships", "/groups/{groupId}/messages",
        "/groups/{groupId}/analysis-runs",
        "/groups/{groupId}/analysis-runs/{runId}", "/groups/{groupId}/reminders",
        "/groups/{groupId}/reminders/{reminderId}",
    }
    actual_paths = set(spec["paths"])
    assert week13_paths <= actual_paths if include_week14 else actual_paths == week13_paths
    assert spec["paths"]["/groups/{groupId}/memberships"]["post"]["operationId"] == "addGroupMember"
    assert spec["paths"]["/groups/{groupId}/analysis-runs"]["post"]["operationId"] == "createAnalysisRun"
    with urlopen(base_url + "/docs", timeout=10) as response:
        assert response.status == 200 and b"SwaggerUIBundle" in response.read()
    with urlopen(base_url + "/swagger-ui/swagger-ui-bundle.js", timeout=10) as response:
        assert response.status == 200 and response.read(32)
    print("Core E2E passed: login, persistence, concurrent membership, errors, pagination and live Swagger.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8080")
    parser.add_argument("--include-week14", action="store_true", help="Allow week 14 paths in live OpenAPI")
    args = parser.parse_args()
    smoke(args.base_url.rstrip("/"), os.environ.get("DEMO_PASSWORD", "SmartSchedule-demo-13"),
          include_week14=args.include_week14)
