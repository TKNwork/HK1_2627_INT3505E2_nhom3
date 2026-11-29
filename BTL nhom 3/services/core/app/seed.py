import os

from .auth import passwords
from .database import connect

accounts = {
    "owner@smartschedule.example.com": "Chủ phòng demo",
    "member@smartschedule.example.com": "Thành viên demo",
    "outsider@smartschedule.example.com": "Người ngoài phòng demo",
}


def seed():
    password_hash = passwords.hash(os.environ["DEMO_PASSWORD"])
    with connect() as connection:
        for email, name in accounts.items():
            connection.execute(
                "INSERT INTO users (email, display_name, password_hash) VALUES (%s, %s, %s) ON CONFLICT (email) DO NOTHING",
                (email, name, password_hash),
            )
        rows = connection.execute(
            "SELECT id, email FROM users WHERE email = ANY(%s) ORDER BY email", (list(accounts),),
        ).fetchall()
    for user in rows:
        print(f"{user['email']}: {user['id']}")


if __name__ == "__main__":
    seed()
